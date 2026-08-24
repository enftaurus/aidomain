"""
ML Router — exposes joblib RandomForest model inference endpoints.
"""
from fastapi import APIRouter, Depends
from app.schemas.schemas import MLPredictInput, MLPredictOutput
from app.services.ml_service import predict_machine_telemetry
from app.db.models.user import User
from app.core.security import get_current_user

router = APIRouter(prefix="/ml", tags=["ML Inference"])


@router.post("/predict", response_model=MLPredictOutput)
async def predict(
    payload: MLPredictInput,
    current_user: User = Depends(get_current_user),
):
    """
    Predict fault_type and machine condition using trained scikit-learn RandomForest joblib models
    on 10 telemetry features.
    """
    features = payload.model_dump()
    res = predict_machine_telemetry(features)
    return res
