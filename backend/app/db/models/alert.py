from sqlalchemy import Column, Integer, String, Float, DateTime, Text, ForeignKey, Boolean, func
from app.db.database import Base


class Alert(Base):
    __tablename__ = "alerts"

    id = Column(Integer, primary_key=True, index=True)
    machine_id = Column(Integer, ForeignKey("machines.id"), nullable=False, index=True)

    # INFO | LOW | MEDIUM | HIGH | CRITICAL
    severity = Column(String(20), nullable=False, default="MEDIUM")
    alert_type = Column(String(100), nullable=False, default="VIBRATION")
    title = Column(String(300), nullable=False)
    description = Column(Text, nullable=True)
    confidence = Column(Float, nullable=True)

    # OPEN | ACKNOWLEDGED | RESOLVED | DISMISSED
    status = Column(String(20), nullable=False, default="OPEN")

    evidence = Column(Text, nullable=True)       # JSON string
    recommended_action = Column(Text, nullable=True)

    # Fault classification: MISALIGNMENT | IMBALANCE | BEARING_FAULT | OVERHANG | LOOSENESS | UNKNOWN
    fault_type = Column(String(50), nullable=True, default="UNKNOWN")

    # Who raised this alert: SYSTEM | ENGINEER | ADMIN | AI
    source = Column(String(20), nullable=True, default="SYSTEM")

    # Feedback / Model Training dataset fields:
    # True = Valid / Correct Fault Alert
    # False = False Alarm / False Positive
    is_correct = Column(Boolean, nullable=True, default=None)
    feedback_notes = Column(Text, nullable=True)
    feedback_at = Column(DateTime(timezone=True), nullable=True)

    created_at = Column(DateTime(timezone=True), server_default=func.now())
    resolved_at = Column(DateTime(timezone=True), nullable=True)
    created_by = Column(Integer, ForeignKey("users.id"), nullable=True)
