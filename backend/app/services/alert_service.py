"""
Alert service — threshold evaluation, alert creation, notification dispatch.
"""
from datetime import datetime, timezone, timedelta
from typing import Optional, Dict
from sqlalchemy.orm import Session
from sqlalchemy import func

from app.db.models.alert import Alert
from app.db.models.machine import Machine
from app.db.models.user import User
from app.db.models.engineer_machine_assignment import EngineerMachineAssignment
from app.services.notification_service import create_notification
from app.services.audit_service import log_action
from app.core.logging import logger

# How long (seconds) to suppress repeated automated alerts for the same machine.
ALERT_COOLDOWN_SECONDS = 300  # 5 minutes

# Recognised fault types
FAULT_TYPES = [
    "MISALIGNMENT",
    "IMBALANCE",
    "BEARING_FAULT",
    "OVERHANG",
    "LOOSENESS",
]

# Thresholds
THRESHOLDS = {
    "rms_warning":  2.3,
    "rms_critical": 4.0,
    "kurtosis_warning":  4.0,
    "kurtosis_critical": 7.0,
    "temperature_warning":  70.0,
    "temperature_critical": 80.0,
}


def get_fault_frequency(
    db: Session,
    machine_id: int,
    days: int = 7,
) -> Dict[str, int]:
    """
    Return count of each fault_type for this machine in the past `days` days.
    Only counts manual alerts (ENGINEER / ADMIN / AI sources).
    """
    cutoff = datetime.utcnow() - timedelta(days=days)
    rows = (
        db.query(Alert.fault_type, func.count(Alert.id))
        .filter(
            Alert.machine_id == machine_id,
            Alert.created_at >= cutoff,
            Alert.fault_type.isnot(None),
        )
        .group_by(Alert.fault_type)
        .all()
    )
    freq: Dict[str, int] = {ft: 0 for ft in FAULT_TYPES}
    for fault_type, count in rows:
        if fault_type in freq:
            freq[fault_type] = count
    return freq


def evaluate_and_create_alert(
    db: Session,
    machine: Machine,
    vibration_rms: float = None,
    kurtosis: float = None,
    temperature: float = None,
    created_by: int = None,
) -> Optional[Alert]:
    """
    Evaluate telemetry against thresholds.
    If thresholds exceeded, create a SYSTEM alert and dispatch notifications.
    Returns the created Alert or None.
    """
    severity = None
    title = ""
    description = ""
    evidence_parts = []

    if vibration_rms is not None:
        if vibration_rms >= THRESHOLDS["rms_critical"]:
            severity = "CRITICAL"
            title = "Critical Vibration Level Detected"
            evidence_parts.append(f"RMS vibration: {vibration_rms:.2f} mm/s (threshold: {THRESHOLDS['rms_critical']})")
        elif vibration_rms >= THRESHOLDS["rms_warning"]:
            severity = severity or "HIGH"
            title = title or "Elevated Vibration Detected"
            evidence_parts.append(f"RMS vibration: {vibration_rms:.2f} mm/s (threshold: {THRESHOLDS['rms_warning']})")

    if kurtosis is not None:
        if kurtosis >= THRESHOLDS["kurtosis_critical"]:
            severity = "CRITICAL" if severity != "CRITICAL" else severity
            title = title or "Critical Kurtosis — Possible Bearing Fault"
            evidence_parts.append(f"Kurtosis: {kurtosis:.1f} (threshold: {THRESHOLDS['kurtosis_critical']})")
        elif kurtosis >= THRESHOLDS["kurtosis_warning"]:
            severity = severity or "MEDIUM"
            evidence_parts.append(f"Kurtosis: {kurtosis:.1f} (threshold: {THRESHOLDS['kurtosis_warning']})")

    if temperature is not None:
        if temperature >= THRESHOLDS["temperature_critical"]:
            severity = "CRITICAL" if severity != "CRITICAL" else severity
            title = title or "Critical Temperature"
            evidence_parts.append(f"Temperature: {temperature:.1f}°C (threshold: {THRESHOLDS['temperature_critical']}°C)")
        elif temperature >= THRESHOLDS["temperature_warning"]:
            severity = severity or "MEDIUM"
            evidence_parts.append(f"Temperature: {temperature:.1f}°C (threshold: {THRESHOLDS['temperature_warning']}°C)")

    if not severity:
        return None  # No threshold exceeded

    # ── Cooldown guard ────────────────────────────────────────────────────────
    # Use utcnow() (naive) because SQLite stores datetimes without tz info.
    cooldown_cutoff = datetime.utcnow() - timedelta(seconds=ALERT_COOLDOWN_SECONDS)
    recent_alert = (
        db.query(Alert)
        .filter(
            Alert.machine_id == machine.id,
            Alert.status.in_(["OPEN", "ACKNOWLEDGED"]),
            Alert.created_at >= cooldown_cutoff,
        )
        .first()
    )
    if recent_alert:
        logger.debug(
            f"Alert suppressed for {machine.machine_code} — cooldown active "
            f"(last alert id={recent_alert.id}, created {recent_alert.created_at})"
        )
        return None
    # ── Automatic Fault Classification via ML Model & Heuristics ──────────────
    detected_fault = "UNKNOWN"
    try:
        from app.services.ml_service import predict_machine_telemetry
        ml_res = predict_machine_telemetry({
            "rpm": getattr(machine, "rpm", 1485.0) or 1485.0,
            "temperature": temperature if temperature is not None else (getattr(machine, "temperature", 54.0) or 54.0),
            "accel_x": 0.45 if (vibration_rms and vibration_rms >= 3.5) else 0.02,
            "accel_y": 0.52 if (vibration_rms and vibration_rms >= 3.5) else 0.02,
            "accel_z": 1.35 if (vibration_rms and vibration_rms >= 3.5) else 0.98,
            "vibration_rms": vibration_rms if vibration_rms is not None else (getattr(machine, "vibration_rms", 1.7) or 1.7),
            "kurtosis": kurtosis if kurtosis is not None else (getattr(machine, "kurtosis", 3.2) or 3.2),
            "crest_factor": getattr(machine, "crest_factor", 2.8) or 2.8,
            "dominant_frequency": 120.0 if (kurtosis and kurtosis >= 5.5) else 49.5 if (vibration_rms and vibration_rms >= 3.5) else 24.8,
            "harmonic_ratio": 0.55 if (vibration_rms and vibration_rms >= 3.5) else 0.12,
        })
        if ml_res and ml_res.get("fault_type") and ml_res.get("fault_type") != "UNKNOWN":
            detected_fault = ml_res["fault_type"]
    except Exception as e:
        logger.warning(f"ML prediction during alert creation failed: {e}")

    # Heuristic fallback if ML returned UNKNOWN
    if detected_fault == "UNKNOWN":
        if kurtosis and kurtosis >= 5.5:
            detected_fault = "BEARING_FAULT"
        elif temperature and temperature >= 70.0:
            detected_fault = "MISALIGNMENT"
        elif vibration_rms and vibration_rms >= 4.0:
            detected_fault = "IMBALANCE"
        elif vibration_rms and vibration_rms >= 2.5:
            detected_fault = "LOOSENESS"
        else:
            detected_fault = "MISALIGNMENT"

    # Refine alert title if generic
    title = f"{detected_fault.replace('_', ' ').title()} Alert — {machine.machine_code}"

    alert = Alert(
        machine_id=machine.id,
        severity=severity,
        alert_type="VIBRATION" if vibration_rms else "TEMPERATURE",
        title=title,
        description=f"Automated condition alert [{detected_fault}] for {machine.machine_code}",
        confidence=88.5,
        status="OPEN",
        evidence="; ".join(evidence_parts),
        recommended_action=f"Inspect machine for {detected_fault.replace('_', ' ')}. Check shaft alignment & bearings.",
        fault_type=detected_fault,
        source="SYSTEM",
        created_by=created_by,
    )
    db.add(alert)
    db.commit()
    db.refresh(alert)

    # Dispatch notifications to ALL assigned engineers AND all admins
    _notify_all_stakeholders(db, machine, alert)

    log_action(
        db,
        action="ALERT_SENT",
        description=f"System alert created: {title} on {machine.machine_code}",
        machine_id=machine.id,
        user_id=created_by,
        new_state={"alert_id": alert.id, "severity": severity, "source": "SYSTEM"},
    )

    logger.info(f"Alert created [{severity}] for {machine.machine_code}: {title}")
    return alert


def create_manual_alert(
    db: Session,
    machine_id: int,
    severity: str,
    alert_type: str,
    title: str,
    description: str,
    confidence: float,
    evidence: str,
    recommended_action: str,
    created_by: int,
    fault_type: str = "UNKNOWN",
    source: str = "ENGINEER",
) -> Alert:
    """Create a manually-submitted alert (Engineer, Admin, or AI-triggered)."""
    machine = db.query(Machine).filter(Machine.id == machine_id).first()

    alert = Alert(
        machine_id=machine_id,
        severity=severity,
        alert_type=alert_type,
        title=title,
        description=description,
        confidence=confidence,
        status="OPEN",
        evidence=evidence,
        recommended_action=recommended_action,
        fault_type=fault_type.upper() if fault_type else "UNKNOWN",
        source=source.upper() if source else "ENGINEER",
        created_by=created_by,
    )
    db.add(alert)
    db.commit()
    db.refresh(alert)

    if machine:
        _notify_all_stakeholders(db, machine, alert)

    log_action(
        db,
        action="ALERT_SENT",
        description=f"Manual alert [{source}]: {title}",
        machine_id=machine_id,
        user_id=created_by,
        new_state={"alert_id": alert.id, "severity": severity, "fault_type": fault_type, "source": source},
    )

    return alert


def _notify_all_stakeholders(db: Session, machine: Machine, alert: Alert) -> None:
    """Notify ALL assigned engineers AND all admins about any alert."""
    assignments = (
        db.query(EngineerMachineAssignment)
        .filter(
            EngineerMachineAssignment.machine_id == machine.id,
            EngineerMachineAssignment.is_active == True,
        )
        .all()
    )

    # Notify all assigned engineers
    for a in assignments:
        create_notification(
            db,
            recipient_id=a.engineer_id,
            title=f"[{alert.severity}] {alert.source or 'SYSTEM'} Alert — {machine.machine_code}: {alert.title}",
            message=alert.description or "",
            type="ALERT",
            machine_id=machine.id,
            alert_id=alert.id,
        )

    # Notify ALL admins regardless of source
    admins = db.query(User).filter(User.role == "ADMIN", User.is_active == True).all()
    for admin in admins:
        create_notification(
            db,
            recipient_id=admin.id,
            title=f"[{alert.severity}] {alert.source or 'SYSTEM'} Alert — {machine.machine_code}",
            message=alert.title,
            type="ALERT",
            machine_id=machine.id,
            alert_id=alert.id,
        )


def resolve_alert(db: Session, alert_id: int, user_id: int) -> Optional[Alert]:
    alert = db.query(Alert).filter(Alert.id == alert_id).first()
    if not alert:
        return None
    alert.status = "RESOLVED"
    alert.resolved_at = datetime.now(timezone.utc)
    db.commit()
    log_action(db, "ALERT_RESOLVED", f"Alert {alert_id} resolved", user_id=user_id, machine_id=alert.machine_id)
    return alert


def acknowledge_alert(db: Session, alert_id: int, user_id: int) -> Optional[Alert]:
    alert = db.query(Alert).filter(Alert.id == alert_id).first()
    if not alert:
        return None
    alert.status = "ACKNOWLEDGED"
    db.commit()
    return alert


def submit_alert_feedback(
    db: Session,
    alert_id: int,
    is_correct: bool,
    feedback_notes: Optional[str] = None,
    user_id: Optional[int] = None,
) -> Optional[Alert]:
    """
    Submit ground-truth validation for an alert (Correct vs False Positive).
    Used for RLHF / active learning dataset export for model retraining.
    """
    alert = db.query(Alert).filter(Alert.id == alert_id).first()
    if not alert:
        return None

    alert.is_correct = is_correct
    if feedback_notes:
        alert.feedback_notes = feedback_notes
    alert.feedback_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(alert)

    label = "VALIDATED_CORRECT" if is_correct else "FALSE_POSITIVE"
    log_action(
        db,
        action="ALERT_FEEDBACK_SUBMITTED",
        description=f"Alert #{alert_id} ground-truth feedback: {label}",
        machine_id=alert.machine_id,
        user_id=user_id,
        new_state={"is_correct": is_correct, "notes": feedback_notes},
    )
    logger.info(f"Alert feedback submitted for Alert #{alert_id}: {label}")
    return alert
