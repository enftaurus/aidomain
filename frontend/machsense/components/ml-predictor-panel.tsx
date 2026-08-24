'use client'

import { useState } from 'react'
import { Brain, Cpu, Play, Sparkles, CheckCircle2, AlertTriangle, Activity, RefreshCw } from 'lucide-react'
import { mlApi, type MLPredictInput, type MLPredictOutput } from '@/lib/api/ml'

interface MLPredictorPanelProps {
  machineId: string
  machineName?: string
  currentTelemetry?: {
    rpm?: number
    temperature?: number
    rms?: number
    kurtosis?: number
    crestFactor?: number
  }
}

// 10 Features defined in user's train_model.py
const FEATURE_FIELDS: { key: keyof Omit<MLPredictInput, 'machine_id'>; label: string; unit: string; step: string; desc: string }[] = [
  { key: 'rpm', label: 'RPM', unit: 'rpm', step: '1', desc: 'Shaft rotational speed' },
  { key: 'temperature', label: 'Temperature', unit: '°C', step: '0.1', desc: 'Bearing housing temperature' },
  { key: 'accel_x', label: 'Accel X', unit: 'g', step: '0.01', desc: 'X-axis acceleration' },
  { key: 'accel_y', label: 'Accel Y', unit: 'g', step: '0.01', desc: 'Y-axis acceleration' },
  { key: 'accel_z', label: 'Accel Z', unit: 'g', step: '0.01', desc: 'Z-axis acceleration' },
  { key: 'vibration_rms', label: 'Vibration RMS', unit: 'mm/s', step: '0.01', desc: 'Overall vibration severity' },
  { key: 'kurtosis', label: 'Kurtosis', unit: '', step: '0.1', desc: 'Signal peakedness' },
  { key: 'crest_factor', label: 'Crest Factor', unit: '', step: '0.1', desc: 'Peak to RMS ratio' },
  { key: 'dominant_frequency', label: 'Dominant Freq', unit: 'Hz', step: '0.1', desc: 'Primary FFT frequency peak' },
  { key: 'harmonic_ratio', label: 'Harmonic Ratio', unit: '', step: '0.01', desc: 'Ratio of 2X+ harmonics' },
]

const PRESETS = [
  {
    name: 'Normal Baseline',
    icon: '🟢',
    values: { rpm: 1485, temperature: 52.0, accel_x: 0.02, accel_y: 0.02, accel_z: 0.98, vibration_rms: 1.6, kurtosis: 3.1, crest_factor: 2.7, dominant_frequency: 24.8, harmonic_ratio: 0.12 },
  },
  {
    name: 'Misalignment',
    icon: '🔴',
    values: { rpm: 1460, temperature: 68.0, accel_x: 0.45, accel_y: 0.52, accel_z: 1.35, vibration_rms: 3.8, kurtosis: 4.8, crest_factor: 3.6, dominant_frequency: 49.5, harmonic_ratio: 0.55 },
  },
  {
    name: 'Bearing Fault',
    icon: '⚡',
    values: { rpm: 1475, temperature: 74.0, accel_x: 0.35, accel_y: 0.40, accel_z: 1.65, vibration_rms: 4.5, kurtosis: 8.2, crest_factor: 5.4, dominant_frequency: 120.0, harmonic_ratio: 0.72 },
  },
  {
    name: 'Imbalance',
    icon: '🟠',
    values: { rpm: 1440, temperature: 64.0, accel_x: 0.78, accel_y: 0.12, accel_z: 1.10, vibration_rms: 4.2, kurtosis: 3.8, crest_factor: 3.2, dominant_frequency: 24.2, harmonic_ratio: 0.25 },
  },
  {
    name: 'Mechanical Looseness',
    icon: '⚙️',
    values: { rpm: 1430, temperature: 61.0, accel_x: 0.62, accel_y: 0.68, accel_z: 1.40, vibration_rms: 3.6, kurtosis: 5.9, crest_factor: 4.1, dominant_frequency: 73.5, harmonic_ratio: 0.85 },
  },
]

export function MLPredictorPanel({ machineId, machineName, currentTelemetry }: MLPredictorPanelProps) {
  const [form, setForm] = useState<Omit<MLPredictInput, 'machine_id'>>({
    rpm: currentTelemetry?.rpm ?? 1485,
    temperature: currentTelemetry?.temperature ?? 54.0,
    accel_x: 0.02,
    accel_y: 0.02,
    accel_z: 0.98,
    vibration_rms: currentTelemetry?.rms ?? 1.7,
    kurtosis: currentTelemetry?.kurtosis ?? 3.2,
    crest_factor: currentTelemetry?.crestFactor ?? 2.8,
    dominant_frequency: 24.8,
    harmonic_ratio: 0.12,
  })

  const [loading, setLoading] = useState(false)
  const [result, setResult] = useState<MLPredictOutput | null>(null)
  const [error, setError] = useState<string | null>(null)

  const handleChange = (key: keyof Omit<MLPredictInput, 'machine_id'>, val: string) => {
    const num = parseFloat(val)
    setForm((prev) => ({ ...prev, [key]: isNaN(num) ? 0 : num }))
  }

  const handleApplyPreset = (presetValues: Omit<MLPredictInput, 'machine_id'>) => {
    setForm(presetValues)
  }

  const handlePredict = async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await mlApi.predict({ machine_id: machineId, ...form })
      setResult(res)
    } catch (err: any) {
      console.error('[ML Predictor] Inference error:', err)
      setError(err?.message || 'Failed to execute ML inference. Ensure backend ML model is running.')
    } finally {
      setLoading(false)
    }
  }

  // ── Unified Diagnosis Logic ────────────────────────────────────────────────
  // Priority: if both models give the same "healthy" story → NORMAL
  // If fault says a real fault and condition says NORMAL → trust the fault model
  // (condition model is more conservative / lower recall on edge cases)
  const faultIsReal = result && !['NORMAL', 'UNKNOWN', ''].includes(result.fault_type)
  const conditionIsNormal = result?.condition === 'NORMAL'

  // Determine the single authoritative label
  const diagnosis = (() => {
    if (!result) return null
    // Both say healthy
    if (!faultIsReal && conditionIsNormal) return {
      label: 'NORMAL OPERATION',
      sublabel: 'No fault detected. Machine operating within healthy parameters.',
      severity: 'normal',
      icon: '✅',
      confidence: Math.round((result.fault_confidence + result.condition_confidence) / 2),
    }
    // Fault model detected a real fault — fault type is the specific root cause
    const faultLabel = result.fault_type.replace(/_/g, ' ')
    const condLabel = result.condition === 'NORMAL' ? 'DEGRADED' : result.condition
    const severityFromCondition: Record<string, string> = {
      CRITICAL: 'critical', WARNING: 'warning', DEGRADED: 'degraded', NORMAL: 'degraded',
    }
    const severity = faultIsReal ? (severityFromCondition[result.condition] ?? 'warning') : 'degraded'
    const FAULT_DESCRIPTIONS: Record<string, string> = {
      BEARING_FAULT: 'Raceway or rolling-element wear — high-frequency impulses detected.',
      IMBALANCE: 'Rotating mass asymmetry — dominant 1× RPM vibration.',
      MISALIGNMENT: 'Shaft/coupling misalignment — elevated 2× harmonics.',
      LOOSENESS: 'Mechanical looseness — sub-harmonic and chaotic vibration.',
      OVERHANG: 'Overhung rotor dynamic instability — excessive bending moment.',
    }
    return {
      label: faultLabel,
      sublabel: FAULT_DESCRIPTIONS[result.fault_type] ?? `${faultLabel} condition detected — inspection recommended.`,
      severity,
      icon: severity === 'critical' ? '🔴' : severity === 'warning' ? '🟠' : '🟡',
      confidence: result.fault_confidence,
      condition: condLabel,
      conditionConfidence: result.condition_confidence,
    }
  })()

  return (
    <div className="panel p-5 space-y-5 border-border shadow-lg">
      {/* ── Header ── */}
      <div className="flex items-center justify-between gap-4 flex-wrap pb-4 border-b border-border">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-purple-500/15 border border-purple-500/30 flex items-center justify-center text-purple-400">
            <Brain className="size-5" />
          </div>
          <div>
            <div className="eyebrow flex items-center gap-2">
              <span className="text-purple-400 font-bold uppercase">{machineId} ML INFERENCE MODEL</span>
              <span>•</span>
              <span>scikit-learn RandomForest (.joblib)</span>
            </div>
            <h2 className="text-lg font-bold">
              Predictive Diagnostics Engine ({machineId})
            </h2>
          </div>
        </div>

        {/* Quick Presets */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-xs text-muted-foreground font-medium mr-1">Presets:</span>
          {PRESETS.map((p) => (
            <button
              key={p.name}
              onClick={() => handleApplyPreset(p.values)}
              className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-secondary/40 hover:bg-secondary/80 border border-border transition-all flex items-center gap-1"
            >
              <span>{p.icon}</span>
              <span>{p.name}</span>
            </button>
          ))}
        </div>
      </div>

      {/* ── 10 Feature Textboxes ── */}
      <div>
        <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground block mb-2">
          Enter 10 Input Telemetry Features for Model Inference:
        </label>
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          {FEATURE_FIELDS.map((f) => (
            <div key={f.key} className="space-y-1 bg-secondary/10 p-2.5 rounded-lg border border-border/60">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-foreground">{f.label}</span>
                <span className="text-[10px] text-muted-foreground">{f.unit}</span>
              </div>
              <input
                type="number"
                step={f.step}
                value={form[f.key]}
                onChange={(e) => handleChange(f.key, e.target.value)}
                className="field-input font-mono text-sm font-bold text-primary py-1 px-2 text-right rounded"
              />
              <div className="text-[10px] text-muted-foreground truncate" title={f.desc}>
                {f.desc}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* ── Submit Action Button ── */}
      <div className="flex items-center justify-between gap-4 pt-2">
        <div className="text-xs text-muted-foreground flex items-center gap-1.5">
          <Sparkles className="size-3.5 text-purple-400" />
          <span>Fuses <strong>fault_type_model.joblib</strong> + <strong>condition_model.joblib</strong> into one unified diagnosis</span>
        </div>

        <button
          onClick={handlePredict}
          disabled={loading}
          className="button primary px-5 py-2.5 text-sm font-semibold flex items-center gap-2 bg-purple-600 hover:bg-purple-700 border-purple-500 shadow-md"
        >
          {loading ? <RefreshCw className="size-4 animate-spin" /> : <Play className="size-4" />}
          <span>{loading ? 'Running ML Inference...' : 'Run Diagnostic Prediction'}</span>
        </button>
      </div>

      {/* ── Error Callout ── */}
      {error && (
        <div className="modal-callout critical text-xs">
          <AlertTriangle className="size-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* ── Unified Diagnosis Result ── */}
      {result && diagnosis && (
        <div className={`space-y-4 pt-4 border-t border-border p-4 rounded-xl ${
          diagnosis.severity === 'critical' ? 'bg-red-950/20 border-red-500/30' :
          diagnosis.severity === 'warning'  ? 'bg-amber-950/20 border-amber-500/30' :
          diagnosis.severity === 'degraded' ? 'bg-yellow-950/20 border-yellow-500/30' :
          'bg-emerald-950/20 border-emerald-500/30'
        }`}>

          {/* ── Single Verdict Banner ── */}
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-3">
              <span className="text-3xl">{diagnosis.icon}</span>
              <div>
                <div className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground mb-0.5">
                  ML Unified Diagnosis — {machineId}
                </div>
                <div className={`text-2xl font-black tracking-tight ${
                  diagnosis.severity === 'critical' ? 'text-red-400' :
                  diagnosis.severity === 'warning'  ? 'text-amber-400' :
                  diagnosis.severity === 'degraded' ? 'text-yellow-400' :
                  'text-emerald-400'
                }`}>
                  {diagnosis.label}
                </div>
                <div className="text-xs text-muted-foreground mt-0.5 max-w-sm">
                  {diagnosis.sublabel}
                </div>
              </div>
            </div>

            <div className="flex flex-col items-end gap-1.5">
              {diagnosis.condition && (
                <span className="text-[11px] text-muted-foreground font-medium">
                  Severity: <span className="font-bold text-foreground">{diagnosis.condition}</span>
                </span>
              )}
              <span className="text-[10px] text-muted-foreground">scikit-learn RandomForest</span>
            </div>
          </div>

          {/* ── Fault Type Probability Breakdown ── */}
          <div className="pt-3 border-t border-border/50">
            <div className="flex items-center justify-between mb-2">
              <div className="text-[11px] font-semibold text-muted-foreground uppercase">
                Fault Type Probabilities
              </div>
              <span className={`text-xs font-bold px-2.5 py-0.5 rounded-full border ${
                diagnosis.severity === 'critical' ? 'bg-red-500/20 text-red-400 border-red-500/40' :
                diagnosis.severity === 'warning'  ? 'bg-amber-500/20 text-amber-400 border-amber-500/40' :
                diagnosis.severity === 'degraded' ? 'bg-yellow-500/20 text-yellow-400 border-yellow-500/40' :
                'bg-emerald-500/20 text-emerald-400 border-emerald-500/40'
              }`}>
                {diagnosis.confidence}% confidence
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1.5">
              {Object.entries(result.fault_probabilities || {}).map(([c, pct]) => (
                <div key={c} className="flex items-center justify-between text-xs gap-2">
                  <span className="w-28 truncate text-muted-foreground font-medium">{c.replace(/_/g, ' ')}</span>
                  <div className="flex-1 bg-secondary/50 h-1.5 rounded-full overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all"
                      style={{
                        width: `${pct}%`,
                        background: c === result.fault_type ? '#a855f7' : '#334155',
                      }}
                    />
                  </div>
                  <span className="w-10 text-right font-mono font-bold text-xs">{pct}%</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export default MLPredictorPanel
