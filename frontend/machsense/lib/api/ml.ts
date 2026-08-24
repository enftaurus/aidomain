import { api } from "./client";

export interface MLPredictInput {
  machine_id?: string;
  rpm: number;
  temperature: number;
  accel_x: number;
  accel_y: number;
  accel_z: number;
  vibration_rms: number;
  kurtosis: number;
  crest_factor: number;
  dominant_frequency: number;
  harmonic_ratio: number;
}

export interface MLPredictOutput {
  fault_type: string;
  fault_confidence: number;
  fault_probabilities: Record<string, number>;
  condition: string;
  condition_confidence: number;
  condition_probabilities: Record<string, number>;
  features_used: Record<string, number>;
}

export const mlApi = {
  predict: (data: MLPredictInput) => api.post<MLPredictOutput>("/ml/predict", data),
};
