"""
ESP32 Router — Dedicated high-throughput Wi-Fi streaming ingestion and graphing endpoints.
Allows ESP32 hardware sensors (vibration, temperature, RPM) to stream time-series telemetry.
"""
from fastapi import APIRouter, Depends, HTTPException, Header, BackgroundTasks
from sqlalchemy.orm import Session
from typing import List, Optional
from pydantic import BaseModel
from datetime import datetime

from app.db.database import get_db, SessionLocal
from app.db.models.machine import Machine
from app.db.models.telemetry import Telemetry
from app.db.models.user import User
from app.services.telemetry_service import ingest_telemetry, should_trigger_report
from app.services.alert_service import evaluate_and_create_alert
from app.services.report_service import trigger_report_pipeline
from app.core.logging import logger

router = APIRouter(prefix="/esp32", tags=["ESP32 Hardware"])


class ESP32Payload(BaseModel):
    device_id: Optional[str] = "ESP32-GENERIC"
    machine_id: int
    rpm: Optional[float] = 1485.0
    temperature: Optional[float] = 54.0
    humidity: Optional[float] = None
    accel_x: Optional[float] = 0.0
    accel_y: Optional[float] = 0.0
    accel_z: Optional[float] = 1.0
    vibration_rms: Optional[float] = 1.7
    kurtosis: Optional[float] = 3.2
    crest_factor: Optional[float] = 2.8
    dominant_frequency: Optional[float] = 25.0


class ESP32AccelPayload(BaseModel):
    device_id: Optional[str] = "esp32-fan-01"
    machine_id: int
    accel_x: float
    accel_y: float
    accel_z: float


class ESP32CommandPayload(BaseModel):
    status: str  # RUNNING | STOPPED


@router.post("/stream", status_code=201)
async def ingest_esp32_stream(
    payload: ESP32Payload,
    background_tasks: BackgroundTasks,
    x_esp32_device_id: Optional[str] = Header(None),
    db: Session = Depends(get_db),
):
    """
    Dedicated ESP32 Wi-Fi Data Ingestion Endpoint.
    Directly streams time-series data from ESP32 microcontrollers.
    Persists data for live graphing, updates machine health, and evaluates threshold alerts.
    """
    device_id = x_esp32_device_id or payload.device_id or "ESP32-UNKNOWN"

    machine = db.query(Machine).filter(Machine.id == payload.machine_id).first()
    if not machine:
        raise HTTPException(status_code=404, detail=f"Machine ID {payload.machine_id} not found")

    record = ingest_telemetry(
        db,
        machine_id=payload.machine_id,
        rpm=payload.rpm,
        temperature=payload.temperature,
        humidity=payload.humidity,
        accel_x=payload.accel_x,
        accel_y=payload.accel_y,
        accel_z=payload.accel_z,
        vibration_rms=payload.vibration_rms,
        kurtosis=payload.kurtosis,
        crest_factor=payload.crest_factor,
        dominant_frequency=payload.dominant_frequency,
    )

    machine_id_val = payload.machine_id
    rms = payload.vibration_rms
    kurt = payload.kurtosis
    temp = payload.temperature

    # Find admin user for report generation attribution
    admin_user = db.query(User).filter(User.role == "ADMIN", User.is_active == True).first()
    user_id = admin_user.id if admin_user else 1

    # Evaluate thresholds in background with own DB session
    background_tasks.add_task(_check_thresholds_bg, machine_id_val, rms, kurt, temp, user_id)

    # Check if critical AI report should be triggered.
    # Pass db so the cooldown check can query for recent reports
    # and avoid generating/emailing a new report every second.
    trigger_reason = should_trigger_report(record, db=db)
    if trigger_reason:
        background_tasks.add_task(_trigger_report_bg, machine_id_val, f"ESP32 Anomaly [{device_id}]: {trigger_reason}", user_id)

    return {
        "status": "ingested",
        "device_id": device_id,
        "machine_code": machine.machine_code,
        "telemetry_id": record.id,
        "recorded_at": record.timestamp.isoformat() if record.timestamp else datetime.utcnow().isoformat(),
        "health_score": machine.health_score,
        "vibration_rms": payload.vibration_rms,
    }



@router.get("/status/{machine_id}")
async def get_machine_status_for_esp32(
    machine_id: int,
    db: Session = Depends(get_db),
):
    """
    Lightweight status endpoint for ESP32 to poll every 500ms.
    Returns ONLY {"status": "RUNNING"|"STOPPED"} — tiny response
    that fits in the ESP32's small JSON buffer and parses reliably.
    """
    machine = db.query(Machine).filter(Machine.id == machine_id).first()
    if not machine:
        raise HTTPException(status_code=404, detail="Machine not found")
    return {"status": machine.status or "RUNNING", "machine_id": machine_id}


@router.get("/stream/{machine_id}")
async def get_esp32_graph_series(
    machine_id: int,
    limit: int = 60,
    db: Session = Depends(get_db),
):
    """
    Graphing API Endpoint.
    Returns formatted time-series data array for Next.js live and historical charts.
    """
    machine = db.query(Machine).filter(Machine.id == machine_id).first()
    if not machine:
        raise HTTPException(status_code=404, detail="Machine not found")

    records = (
        db.query(Telemetry)
        .filter(Telemetry.machine_id == machine_id)
        .order_by(Telemetry.timestamp.desc())
        .limit(limit)
        .all()
    )

    # Return the actual stored values from DB — never force-zero based on status.
    # Status is returned separately; the frontend decides what to display.
    # Forward-fill any missing/null values from previous readings.
    chronological = list(reversed(records))
    last_valid_rms = machine.vibration_rms or 0.0
    last_valid_rpm = machine.rpm or 0.0
    last_valid_temp = machine.temperature or 25.0
    last_valid_kurt = machine.kurtosis or 0.0
    last_valid_crest = machine.crest_factor or 0.0

    series = []
    for r in chronological:
        # Forward-fill ONLY on None (missing/dropped packet).
        # 0 is a real measurement (fan stopped) — never replace it with last_valid.
        rpm_val   = r.rpm            if r.rpm            is not None else last_valid_rpm
        rms_val   = r.vibration_rms  if r.vibration_rms  is not None else last_valid_rms
        temp_val  = r.temperature    if r.temperature     is not None else last_valid_temp
        kurt_val  = r.kurtosis       if r.kurtosis        is not None else last_valid_kurt
        crest_val = r.crest_factor   if r.crest_factor    is not None else last_valid_crest
        dom_freq_val = r.dominant_frequency if r.dominant_frequency is not None else 0.0
        health_val   = r.health_score       if r.health_score       is not None else 0.0

        # Update forward-fill trackers only when we receive a non-None reading
        if r.rpm            is not None: last_valid_rpm   = r.rpm
        if r.vibration_rms  is not None: last_valid_rms   = r.vibration_rms
        if r.temperature    is not None: last_valid_temp  = r.temperature
        if r.kurtosis       is not None: last_valid_kurt  = r.kurtosis
        if r.crest_factor   is not None: last_valid_crest = r.crest_factor

        series.append({
            "timestamp": r.timestamp.isoformat() if r.timestamp else datetime.utcnow().isoformat(),
            "rpm": round(float(rpm_val), 1),
            "temperature": round(float(temp_val), 1),
            "humidity": round(float(r.humidity or 0.0), 1),
            "vibration_rms": round(float(rms_val), 3),
            "kurtosis": round(float(kurt_val), 2),
            "crest_factor": round(float(crest_val), 2),
            "dominant_frequency": round(float(dom_freq_val), 1),
            "accel_x": round(float(r.accel_x or 0.0), 3),
            "accel_y": round(float(r.accel_y or 0.0), 3),
            "accel_z": round(float(r.accel_z or 0.0), 3),
            "health_score": round(float(health_val), 1),
        })

    return {
        "machine_id": machine.id,
        "machine_code": machine.machine_code,
        "name": machine.name,
        "status": machine.status,
        "health_score": machine.health_score,
        "baseline": {
            "rms": [1.4, 2.0],
            "temperature": [51, 57],
            "rpm": [1470, 1500],
            "kurtosis": [2.9, 3.7],
        },
        "total_samples": len(series),
        "series": series,
    }


@router.get("/devices")
async def list_esp32_devices(db: Session = Depends(get_db)):
    """
    List connected ESP32 hardware devices and their monitored machines.
    """
    machines = db.query(Machine).all()
    devices = [
        {
            "device_id": f"ESP32-{m.machine_code}",
            "machine_id": m.id,
            "machine_code": m.machine_code,
            "machine_name": m.name,
            "status": "ONLINE" if m.status != "OFFLINE" else "OFFLINE",
            "last_rms": m.vibration_rms,
            "last_temperature": m.temperature,
            "health_score": m.health_score,
        }
        for m in machines
    ]
    return {"total_devices": len(devices), "devices": devices}


@router.post("/accel", status_code=201)
async def ingest_esp32_accel(payload: ESP32AccelPayload, db: Session = Depends(get_db)):
    """
    High-frequency live accelerometer stream endpoint (every 200ms).
    Ingests x/y/z raw acceleration values.
    """
    record = ingest_telemetry(
        db,
        machine_id=payload.machine_id,
        accel_x=payload.accel_x,
        accel_y=payload.accel_y,
        accel_z=payload.accel_z,
    )
    return {"status": "ingested", "telemetry_id": record.id}


@router.post("/command/{machine_id}")
async def send_esp32_command(
    machine_id: int,
    payload: ESP32CommandPayload,
    db: Session = Depends(get_db),
):
    """
    Send remote control command (STOPPED / RUNNING) to ESP32 fan hardware.
    Updates DB machine.status which ESP32 status poll reads every 2s to stop/start physical fan PWM.
    """
    machine = db.query(Machine).filter(Machine.id == machine_id).first()
    if not machine:
        raise HTTPException(status_code=404, detail="Machine not found")

    new_status = payload.status.upper()
    if new_status not in ("RUNNING", "STOPPED", "WARNING", "CRITICAL"):
        raise HTTPException(status_code=400, detail="Invalid status command")

    machine.status = new_status
    if new_status == "STOPPED":
        machine.health_score = 0.0
    elif new_status == "RUNNING" and machine.health_score == 0.0:
        machine.health_score = 94.0

    db.commit()
    db.refresh(machine)

    from app.services.audit_service import log_action
    log_action(
        db,
        action="REMOTE_HARDWARE_COMMAND",
        description=f"Remote command sent to Machine #{machine_id}: status={new_status}",
        machine_id=machine_id,
        new_state={"status": new_status},
    )

    logger.info(f"Remote command applied to Machine #{machine_id}: {new_status}")
    return {"status": "command_applied", "machine_id": machine_id, "machine_status": machine.status}


def _check_thresholds_bg(machine_id: int, vibration_rms, kurtosis, temperature, user_id: int):
    """Background threshold evaluation using a fresh DB session."""
    db = SessionLocal()
    try:
        machine = db.query(Machine).filter(Machine.id == machine_id).first()
        if machine:
            evaluate_and_create_alert(
                db, machine,
                vibration_rms=vibration_rms,
                kurtosis=kurtosis,
                temperature=temperature,
                created_by=user_id,
            )
    except Exception as e:
        logger.error(f"ESP32 threshold check error: {e}")
    finally:
        db.close()


def _trigger_report_bg(machine_id: int, trigger_reason: str, user_id: int):
    """Background report pipeline using a fresh DB session."""
    db = SessionLocal()
    try:
        machine = db.query(Machine).filter(Machine.id == machine_id).first()
        if machine:
            trigger_report_pipeline(db, machine, trigger_reason, None, None, user_id, True)
    except Exception as e:
        logger.error(f"ESP32 report pipeline error: {e}")
    finally:
        db.close()
