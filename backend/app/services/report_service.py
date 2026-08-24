"""
Report service — orchestrates:
AI Report → HTML templates → PDF → Email → DB record
"""
import json
from datetime import datetime
from typing import Optional, List
from sqlalchemy.orm import Session

from app.db.models.machine import Machine
from app.db.models.report import Report
from app.db.models.user import User
from app.db.models.telemetry import Telemetry
from app.db.models.engineer_machine_assignment import EngineerMachineAssignment
from app.ai.report_generator import generate_report
from app.services.pdf_service import generate_engineer_report_pdf, generate_admin_report_pdf
from app.services.email_service import send_alert_email_rich
from app.core.logging import logger

# Human-readable fault type labels
FAULT_LABELS = {
    "MISALIGNMENT": "Misalignment",
    "IMBALANCE": "Imbalance",
    "BEARING_FAULT": "Bearing Fault",
    "OVERHANG": "Overhang",
    "LOOSENESS": "Looseness",
    "UNKNOWN": "Unknown / Unclassified",
}


def _get_recent_telemetry(db: Session, machine_id: int, limit: int = 10) -> list:
    """Fetch last N telemetry readings for the machine."""
    records = (
        db.query(Telemetry)
        .filter(Telemetry.machine_id == machine_id)
        .order_by(Telemetry.timestamp.desc())
        .limit(limit)
        .all()
    )
    return [
        {
            "timestamp": r.timestamp.strftime("%H:%M:%S") if r.timestamp else "—",
            "rpm": f"{r.rpm:.0f}" if r.rpm else "—",
            "temperature": f"{r.temperature:.1f}" if r.temperature else "—",
            "vibration_rms": f"{r.vibration_rms:.3f}" if r.vibration_rms else "—",
            "kurtosis": f"{r.kurtosis:.2f}" if r.kurtosis else "—",
            "crest_factor": f"{r.crest_factor:.2f}" if r.crest_factor else "—",
            "health_score": f"{r.health_score:.0f}" if r.health_score else "—",
        }
        for r in reversed(records)
    ]


def _build_template_context(
    machine: Machine,
    ai_result,
    trigger_event: str,
    fault_type: str = "UNKNOWN",
    fault_frequency: dict = None,
    db: Session = None,
) -> dict:
    """Build context dict for both HTML templates."""
    now = datetime.utcnow().strftime("%Y-%m-%d %H:%M UTC")

    telemetry_series = []
    if db is not None:
        telemetry_series = _get_recent_telemetry(db, machine.id, 10)

    freq = fault_frequency or {}
    # Build bar data: list of {label, key, count, pct}
    max_count = max(freq.values(), default=1) or 1
    fault_bars = [
        {
            "key": k,
            "label": FAULT_LABELS.get(k, k),
            "count": freq.get(k, 0),
            "pct": round((freq.get(k, 0) / max_count) * 100),
        }
        for k in ["MISALIGNMENT", "IMBALANCE", "BEARING_FAULT", "OVERHANG", "LOOSENESS"]
    ]

    return {
        "machine": {
            "code": machine.machine_code,
            "name": machine.name,
            "location": machine.location or "—",
            "type": machine.machine_type or "—",
            "status": machine.status,
            "health_score": machine.health_score,
            "rpm": machine.rpm,
            "temperature": machine.temperature,
            "vibration_rms": machine.vibration_rms,
            "kurtosis": machine.kurtosis,
            "crest_factor": machine.crest_factor,
        },
        "ai": ai_result.to_dict(),
        "trigger_event": trigger_event,
        "generated_at": now,
        "fault_type": fault_type.upper() if fault_type else "UNKNOWN",
        "fault_type_label": FAULT_LABELS.get((fault_type or "UNKNOWN").upper(), fault_type),
        "fault_bars": fault_bars,
        "telemetry_series": telemetry_series,
    }


def trigger_report_pipeline(
    db: Session,
    machine: Machine,
    trigger_event: str = "Manual",
    alert_id: Optional[int] = None,
    maintenance_id: Optional[int] = None,
    generated_by: Optional[int] = None,
    send_emails: bool = True,
    fault_type: str = "UNKNOWN",
    fault_frequency: dict = None,
) -> List[Report]:
    """
    Full report pipeline:
    1. AI report generation
    2. HTML context build (includes fault_type, frequency, telemetry series)
    3. Engineer PDF + Admin PDF
    4. DB record creation
    5. Rich HTML email + PDF attachment dispatch
    Returns list of created Report records.
    """
    reports = []

    # 1. AI report
    ai_result = generate_report(db, machine, trigger_event)
    ai_json = json.dumps(ai_result.to_dict())
    context = _build_template_context(
        machine, ai_result, trigger_event,
        fault_type=fault_type,
        fault_frequency=fault_frequency or {},
        db=db,
    )

    # 2. Generate engineer PDF
    eng_pdf = generate_engineer_report_pdf(context)
    eng_report = Report(
        machine_id=machine.id,
        alert_id=alert_id,
        maintenance_id=maintenance_id,
        report_type="ENGINEER",
        trigger_event=trigger_event,
        ai_result=ai_json,
        pdf_path=eng_pdf,
        generated_by=generated_by,
    )
    db.add(eng_report)

    # 3. Generate admin PDF
    admin_pdf = generate_admin_report_pdf(context)
    admin_report = Report(
        machine_id=machine.id,
        alert_id=alert_id,
        maintenance_id=maintenance_id,
        report_type="ADMIN",
        trigger_event=trigger_event,
        ai_result=ai_json,
        pdf_path=admin_pdf,
        generated_by=generated_by,
    )
    db.add(admin_report)
    db.commit()
    db.refresh(eng_report)
    db.refresh(admin_report)
    reports.extend([eng_report, admin_report])

    # 4. Email dispatch
    if send_emails:
        _dispatch_emails(db, machine, eng_pdf, admin_pdf, generated_by, context)

    logger.info(f"Report pipeline complete for {machine.machine_code}")
    return reports


def _dispatch_emails(
    db: Session,
    machine: Machine,
    eng_pdf: Optional[str],
    admin_pdf: Optional[str],
    generated_by: Optional[int] = None,
    context: dict = None,
) -> None:
    """
    Send rich HTML + PDF emails to BOTH assigned engineers AND all admins.
    Engineers receive the engineer PDF; admins receive the admin PDF.
    """
    ctx = context or {}
    fault_type_label = ctx.get("fault_type_label", "Unknown")
    fault_bars = ctx.get("fault_bars", [])
    telemetry_series = ctx.get("telemetry_series", [])

    # Find assigned engineers for this machine
    assignments = (
        db.query(EngineerMachineAssignment)
        .filter(
            EngineerMachineAssignment.machine_id == machine.id,
            EngineerMachineAssignment.is_active == True,
        )
        .all()
    )
    engineer_ids = [a.engineer_id for a in assignments]
    engineers = db.query(User).filter(User.id.in_(engineer_ids)).all() if engineer_ids else []

    # Fallback to all active engineers if none assigned specifically
    if not engineers:
        engineers = db.query(User).filter(User.role == "ENGINEER", User.is_active == True).all()

    # All admins always get notified
    admins = db.query(User).filter(User.role == "ADMIN", User.is_active == True).all()

    # Send to engineers with engineer PDF
    for eng in engineers:
        logger.info(f"Sending Technical Engineer Report PDF to assigned engineer {eng.email}")
        send_alert_email_rich(
            recipient=eng.email,
            machine_code=machine.machine_code,
            fault_type_label=fault_type_label,
            fault_bars=fault_bars,
            telemetry_series=telemetry_series,
            pdf_path=eng_pdf or "",
            role="ENGINEER",
        )

    # Send to admins with admin PDF
    for adm in admins:
        logger.info(f"Sending Operational Admin Report PDF to factory admin {adm.email}")
        send_alert_email_rich(
            recipient=adm.email,
            machine_code=machine.machine_code,
            fault_type_label=fault_type_label,
            fault_bars=fault_bars,
            telemetry_series=telemetry_series,
            pdf_path=admin_pdf or "",
            role="ADMIN",
        )

