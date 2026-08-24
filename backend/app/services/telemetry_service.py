"""
Telemetry service — ingest telemetry, compute derived features, update machine snapshot.
Source-agnostic: mock or ESP32 both enter the same pipeline.
"""
import math
from datetime import datetime, timedelta
from typing import Optional, List
from sqlalchemy.orm import Session
from app.db.models.telemetry import Telemetry
from app.db.models.machine import Machine
from app.core.logging import logger


def _compute_health_score(
    vibration_rms: Optional[float],
    kurtosis: Optional[float],
    temperature: Optional[float],
) -> float:
    """Simple heuristic health score 0–100."""
    score = 100.0

    if vibration_rms is not None:
        if vibration_rms >= 4.5:
            score -= 45
        elif vibration_rms >= 3.0:
            score -= 25
        elif vibration_rms >= 2.0:
            score -= 10

    if kurtosis is not None:
        if kurtosis >= 8.0:
            score -= 30
        elif kurtosis >= 5.0:
            score -= 15
        elif kurtosis >= 4.0:
            score -= 5

    if temperature is not None:
        if temperature >= 80:
            score -= 20
        elif temperature >= 70:
            score -= 10
        elif temperature >= 65:
            score -= 5

    return max(0.0, score)


def ingest_telemetry(
    db: Session,
    machine_id: int,
    rpm: Optional[float] = None,
    temperature: Optional[float] = None,
    humidity: Optional[float] = None,
    accel_x: Optional[float] = None,
    accel_y: Optional[float] = None,
    accel_z: Optional[float] = None,
    vibration_rms: Optional[float] = None,
    kurtosis: Optional[float] = None,
    crest_factor: Optional[float] = None,
    dominant_frequency: Optional[float] = None,
    health_score: Optional[float] = None,
) -> Telemetry:
    """
    Ingest a single telemetry sample.
    Computes health_score if not provided.
    Updates the machine snapshot.
    """
    machine = db.query(Machine).filter(Machine.id == machine_id).first()

    # Always store the REAL values received from hardware.
    # If the ESP32 is sending non-zero RPM/RMS, the fan is physically running —
    # don't zero out good data just because the DB status is stale.
    # The frontend is responsible for showing 0 when status == STOPPED.

    # Only treat as stopped if ESP32 explicitly sends rpm=0 AND no vibration
    hw_is_stopped = (rpm is not None and rpm == 0.0 and
                     vibration_rms is not None and vibration_rms == 0.0)

    final_rpm = rpm if rpm is not None else (machine.rpm if machine else 0.0)
    final_temp = temperature if temperature is not None else (machine.temperature if machine else 25.0)
    final_rms = vibration_rms if vibration_rms is not None else (machine.vibration_rms if machine else 0.0)
    final_kurt = kurtosis if kurtosis is not None else (machine.kurtosis if machine else 0.0)
    final_crest = crest_factor if crest_factor is not None else (machine.crest_factor if machine else 0.0)
    final_freq = dominant_frequency if dominant_frequency is not None else (machine.dominant_frequency if (machine and hasattr(machine, 'dominant_frequency')) else 0.0)
    computed_health = 0.0 if hw_is_stopped else (health_score or _compute_health_score(final_rms, final_kurt, final_temp))

    record = Telemetry(
        machine_id=machine_id,
        rpm=final_rpm,
        temperature=final_temp,
        humidity=humidity,
        accel_x=accel_x if accel_x is not None else 0.0,
        accel_y=accel_y if accel_y is not None else 0.0,
        accel_z=accel_z if accel_z is not None else 0.0,
        vibration_rms=final_rms,
        kurtosis=final_kurt,
        crest_factor=final_crest,
        dominant_frequency=final_freq,
        health_score=computed_health,
    )
    db.add(record)

    # Update machine live snapshot
    if machine:
        if rpm is not None:
            machine.rpm = rpm
        if temperature is not None:
            machine.temperature = temperature
        if vibration_rms is not None:
            machine.vibration_rms = vibration_rms
        if kurtosis is not None:
            machine.kurtosis = kurtosis
        if crest_factor is not None:
            machine.crest_factor = crest_factor
        machine.health_score = computed_health

        # STOPPED / MAINTENANCE / OFFLINE are user-controlled protected states.
        # Telemetry ingestion must NEVER auto-restore from these —
        # only an explicit /command or /control endpoint should do that.
        # Auto-update status only when the machine is in a dynamic state.
        if machine.status and machine.status.upper() not in ("STOPPED", "MAINTENANCE", "OFFLINE"):
            if computed_health < 40:
                machine.status = "CRITICAL"
            elif computed_health < 65:
                machine.status = "WARNING"
            elif machine.status in ("CRITICAL", "WARNING"):
                machine.status = "RUNNING"

    db.commit()
    db.refresh(record)
    logger.debug(f"Telemetry ingested for machine {machine_id}: RMS={final_rms}, health={computed_health:.1f}")
    return record


def get_recent_telemetry(db: Session, machine_id: int, limit: int = 60) -> List[Telemetry]:
    return (
        db.query(Telemetry)
        .filter(Telemetry.machine_id == machine_id)
        .order_by(Telemetry.timestamp.desc())
        .limit(limit)
        .all()
    )


def should_trigger_report(
    telemetry: Telemetry,
    db: Optional[Session] = None,
    report_cooldown_seconds: int = 600,  # 10 minutes between automated reports
) -> Optional[str]:
    """
    Return a trigger reason string if this telemetry reading warrants a report,
    None otherwise.

    If db is provided, suppresses the trigger when a report for the same machine
    was already generated within report_cooldown_seconds (default 10 min).
    This prevents sending an email on every ESP32 telemetry packet.
    """
    reason: Optional[str] = None

    if telemetry.vibration_rms and telemetry.vibration_rms >= 4.0:
        reason = f"RMS vibration {telemetry.vibration_rms:.2f} mm/s exceeds critical threshold (4.0)"
    elif telemetry.kurtosis and telemetry.kurtosis >= 7.0:
        reason = f"Kurtosis {telemetry.kurtosis:.1f} exceeds critical threshold (7.0)"
    elif telemetry.temperature and telemetry.temperature >= 80:
        reason = f"Temperature {telemetry.temperature:.1f}°C exceeds critical threshold (80°C)"
    elif telemetry.health_score and telemetry.health_score < 40:
        reason = f"Health score {telemetry.health_score:.0f}% critically low"

    if reason is None:
        return None

    # ── Report cooldown guard ─────────────────────────────────────────────────
    # If a DB session is provided, check whether a report was already generated
    # for this machine recently. If so, suppress the trigger to avoid sending
    # an email every second while the machine is in a fault state.
    if db is not None:
        from app.db.models.report import Report
        cutoff = datetime.utcnow() - timedelta(seconds=report_cooldown_seconds)
        recent_report = (
            db.query(Report)
            .filter(
                Report.machine_id == telemetry.machine_id,
                Report.generated_at >= cutoff,
            )
            .first()
        )
        if recent_report:
            logger.debug(
                f"Report suppressed for machine {telemetry.machine_id} \u2014 cooldown active "
                f"(last report id={recent_report.id}, generated {recent_report.generated_at})"
            )
            return None
    # ── End report cooldown guard ─────────────────────────────────────────────

    return reason
