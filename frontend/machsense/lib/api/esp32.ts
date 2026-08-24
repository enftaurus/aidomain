/**
 * MachSense ESP32 Hardware API
 * Wraps the /esp32/* endpoints for the hardware-connected machine (M-001 / machine_id=1).
 */
import { api } from "./client";

export interface ESP32DataPoint {
  timestamp: string;
  rpm: number;
  temperature: number;
  humidity?: number;
  accel_x?: number;
  accel_y?: number;
  accel_z?: number;
  vibration_rms: number;
  kurtosis: number;
  crest_factor: number;
  dominant_frequency?: number;
  health_score: number;
}

export interface ESP32StreamResponse {
  machine_id: number;
  machine_code: string;
  name: string;
  status: string;
  health_score: number;
  baseline: {
    rms: [number, number];
    temperature: [number, number];
    rpm: [number, number];
    kurtosis: [number, number];
  };
  total_samples: number;
  series: ESP32DataPoint[];
}

export interface ESP32Device {
  device_id: string;
  machine_id: number;
  machine_code: string;
  machine_name: string;
  status: string;
  last_rms: number | null;
  last_temperature: number | null;
  health_score: number;
}

export interface ESP32DevicesResponse {
  total_devices: number;
  devices: ESP32Device[];
}

export const esp32Api = {
  /** Fetch latest time-series for a hardware machine. limit=60 gives 60 data points. */
  getStream: (machineId: number, limit = 60) =>
    api.get<ESP32StreamResponse>(`/esp32/stream/${machineId}?limit=${limit}`),

  /** List all ESP32 hardware devices */
  listDevices: () => api.get<ESP32DevicesResponse>("/esp32/devices"),

  /** Send remote control command to stop or start physical ESP32 fan hardware PWM */
  sendCommand: (machineId: number, status: "RUNNING" | "STOPPED") =>
    api.post<{ status: string; machine_id: number; machine_status: string }>(`/esp32/command/${machineId}`, { status }),
};
