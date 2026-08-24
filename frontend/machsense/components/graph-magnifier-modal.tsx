'use client'

import { useState, useMemo } from 'react'
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
  Brush,
  ResponsiveContainer,
  Legend,
} from 'recharts'
import { X, Activity, Thermometer, Wind, Waves, BarChart3, Zap, RefreshCw, ZoomIn } from 'lucide-react'

export interface SignalDataPoint {
  timestamp: string | number
  vibration_rms?: number
  rpm?: number
  temperature?: number
  kurtosis?: number
  crest_factor?: number
  dominant_frequency?: number
  [key: string]: any
}

interface GraphMagnifierModalProps {
  title?: string
  machineId?: string
  data: SignalDataPoint[]
  initialMetric?: string
  onClose: () => void
}

const METRIC_CONFIGS: Record<string, { label: string; unit: string; color: string; decimals: number; icon: any }> = {
  vibration_rms:      { label: 'Vibration RMS',  unit: 'mm/s', color: '#2563eb', decimals: 3, icon: Activity },
  rpm:                { label: 'Fan Speed RPM',   unit: 'RPM',  color: '#16a34a', decimals: 0, icon: Wind },
  temperature:        { label: 'Temperature',     unit: '°C',   color: '#d97706', decimals: 1, icon: Thermometer },
  kurtosis:           { label: 'Kurtosis',        unit: '',     color: '#dc2626', decimals: 2, icon: Waves },
  crest_factor:       { label: 'Crest Factor',    unit: '',     color: '#7c3aed', decimals: 2, icon: BarChart3 },
  dominant_frequency: { label: 'Dominant Freq',   unit: 'Hz',   color: '#ea580c', decimals: 1, icon: Zap },
}

function fmtTs(val: string | number) {
  try {
    const d = typeof val === 'number' ? new Date(val) : new Date(val)
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  } catch {
    return String(val)
  }
}

/* ── Custom tooltip ──────────────────────────────────────────────────────── */
function CustomTooltip({ active, payload, label, metricKey }: any) {
  if (!active || !payload || !payload.length) return null
  const cfg = METRIC_CONFIGS[metricKey] || METRIC_CONFIGS['vibration_rms']
  const val = payload[0]?.value as number
  return (
    <div style={{
      background: '#fff',
      border: '1px solid #e2e8f0',
      borderRadius: 8,
      padding: '10px 14px',
      boxShadow: '0 4px 16px rgba(0,0,0,.10)',
      fontSize: 12,
      minWidth: 160,
    }}>
      <div style={{ color: '#64748b', marginBottom: 5, fontSize: 10 }}>{fmtTs(label)}</div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
        <span style={{ width: 8, height: 8, borderRadius: '50%', background: cfg.color, display: 'inline-block' }} />
        <strong style={{ color: '#0f172a', fontSize: 14 }}>
          {typeof val === 'number' ? val.toFixed(cfg.decimals) : val} {cfg.unit}
        </strong>
      </div>
      <div style={{ color: '#94a3b8', fontSize: 10, marginTop: 3 }}>{cfg.label}</div>
    </div>
  )
}

/* ── Stats bar ───────────────────────────────────────────────────────────── */
function StatsBar({ values, cfg }: { values: number[]; cfg: typeof METRIC_CONFIGS[string] }) {
  if (!values.length) return null
  const min = Math.min(...values)
  const max = Math.max(...values)
  const mean = values.reduce((a, b) => a + b, 0) / values.length
  const latest = values.at(-1) ?? 0
  const delta = latest - mean

  const stat = (label: string, v: number) => (
    <div style={{ textAlign: 'center', flex: 1 }}>
      <div style={{ fontSize: 9, color: '#94a3b8', marginBottom: 2, textTransform: 'uppercase', letterSpacing: '.08em' }}>{label}</div>
      <div style={{ fontSize: 14, fontWeight: 700, color: '#0f172a' }}>{v.toFixed(cfg.decimals)}</div>
      <div style={{ fontSize: 9, color: '#64748b' }}>{cfg.unit}</div>
    </div>
  )

  return (
    <div style={{
      display: 'flex',
      alignItems: 'stretch',
      border: '1px solid #e2e8f0',
      borderRadius: 8,
      background: '#f8fafc',
      overflow: 'hidden',
      margin: '0 0 14px',
    }}>
      {stat('Min', min)}
      <div style={{ width: 1, background: '#e2e8f0' }} />
      {stat('Mean', mean)}
      <div style={{ width: 1, background: '#e2e8f0' }} />
      {stat('Max', max)}
      <div style={{ width: 1, background: '#e2e8f0' }} />
      {stat('Latest', latest)}
      <div style={{ width: 1, background: '#e2e8f0' }} />
      <div style={{ textAlign: 'center', flex: 1, padding: '8px 0' }}>
        <div style={{ fontSize: 9, color: '#94a3b8', marginBottom: 2, textTransform: 'uppercase', letterSpacing: '.08em' }}>Δ vs Mean</div>
        <div style={{ fontSize: 14, fontWeight: 700, color: delta > 0 ? '#dc2626' : '#16a34a' }}>
          {delta > 0 ? '+' : ''}{delta.toFixed(cfg.decimals)}
        </div>
        <div style={{ fontSize: 9, color: '#64748b' }}>{cfg.unit}</div>
      </div>
    </div>
  )
}

/* ── Main modal ─────────────────────────────────────────────────────────── */
export function GraphMagnifierModal({
  title = 'Signal Inspection',
  machineId = 'M-001',
  data,
  initialMetric = 'vibration_rms',
  onClose,
}: GraphMagnifierModalProps) {
  const [metricKey, setMetricKey] = useState<string>(initialMetric)
  const [windowSize, setWindowSize] = useState<number>(60)
  const [brushStart, setBrushStart] = useState<number | undefined>(undefined)
  const [brushEnd, setBrushEnd] = useState<number | undefined>(undefined)
  const [selectedPt, setSelectedPt] = useState<SignalDataPoint | null>(null)

  const cfg = METRIC_CONFIGS[metricKey] || METRIC_CONFIGS['vibration_rms']
  const MetricIcon = cfg.icon

  const visibleData = useMemo(() => {
    if (!data || data.length === 0) return []
    return data.slice(-windowSize)
  }, [data, windowSize])

  const chartData = useMemo(() =>
    visibleData.map((d) => {
      const val = d[metricKey] ?? d[metricKey.replace('_', '')] ?? 0
      return {
        ts: typeof d.timestamp === 'number' ? d.timestamp : new Date(d.timestamp).getTime(),
        value: typeof val === 'number' ? val : parseFloat(val) || 0,
        raw: d,
      }
    }),
    [visibleData, metricKey]
  )

  const seriesValues = chartData.map((d) => d.value)

  const yMin = useMemo(() => {
    if (!seriesValues.length) return 0
    const spread = Math.max(...seriesValues) - Math.min(...seriesValues)
    return Math.min(...seriesValues) - Math.max(spread * 0.15, 0.05)
  }, [seriesValues])

  const yMax = useMemo(() => {
    if (!seriesValues.length) return 1
    const spread = Math.max(...seriesValues) - Math.min(...seriesValues)
    return Math.max(...seriesValues) + Math.max(spread * 0.15, 0.05)
  }, [seriesValues])

  const isZoomed =
    brushStart !== undefined &&
    brushEnd !== undefined &&
    (brushStart > 0 || brushEnd < chartData.length - 1)

  const resetZoom = () => {
    setBrushStart(undefined)
    setBrushEnd(undefined)
  }

  // All available metrics present in data
  const availableMetrics = Object.keys(METRIC_CONFIGS).filter((k) =>
    visibleData.some((d) => d[k] != null)
  )

  return (
    <div
      style={{
        position: 'fixed', inset: 0, zIndex: 50,
        display: 'grid', placeItems: 'center',
        padding: 20,
        background: 'rgba(0,0,0,.45)',
      }}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        style={{
          width: 'min(900px, 95vw)',
          maxHeight: '92vh',
          display: 'flex',
          flexDirection: 'column',
          background: '#fff',
          border: '1px solid #e2e8f0',
          borderRadius: 14,
          boxShadow: '0 20px 60px rgba(0,0,0,.14)',
          overflow: 'hidden',
        }}
        role="dialog"
        aria-modal="true"
      >
        {/* ── Header ── */}
        <div style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          padding: '16px 20px', borderBottom: '1px solid #e2e8f0',
          flexShrink: 0,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div style={{
              width: 32, height: 32, borderRadius: 8,
              background: `${cfg.color}14`, display: 'grid', placeItems: 'center',
              color: cfg.color,
            }}>
              <MetricIcon style={{ width: 16, height: 16 }} />
            </div>
            <div>
              <div style={{ fontSize: 10, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '.1em' }}>
                Signal Inspection · {machineId}
              </div>
              <h2 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: '#0f172a' }}>{title}</h2>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {isZoomed && (
              <button
                onClick={resetZoom}
                style={{
                  display: 'flex', alignItems: 'center', gap: 5,
                  padding: '5px 10px', border: '1px solid #e2e8f0',
                  borderRadius: 6, background: '#f8fafc', fontSize: 11, fontWeight: 600,
                  cursor: 'pointer', color: '#334155',
                }}
              >
                <RefreshCw style={{ width: 11, height: 11 }} /> Reset Zoom
              </button>
            )}
            <button
              onClick={onClose}
              aria-label="Close"
              style={{
                width: 30, height: 30, border: '1px solid #e2e8f0',
                borderRadius: 7, background: '#f8fafc', cursor: 'pointer',
                display: 'grid', placeItems: 'center', color: '#64748b',
              }}
            >
              <X style={{ width: 14, height: 14 }} />
            </button>
          </div>
        </div>

        {/* ── Controls ── */}
        <div style={{
          display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
          padding: '10px 20px', borderBottom: '1px solid #f1f5f9',
          flexShrink: 0, background: '#fafafa',
        }}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {availableMetrics.map((k) => {
              const c = METRIC_CONFIGS[k]
              const Ic = c.icon
              const active = k === metricKey
              return (
                <button
                  key={k}
                  onClick={() => { setMetricKey(k); resetZoom(); setSelectedPt(null) }}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 5,
                    padding: '5px 10px', border: `1px solid ${active ? c.color : '#e2e8f0'}`,
                    borderRadius: 20, fontSize: 11, fontWeight: active ? 700 : 500,
                    cursor: 'pointer',
                    background: active ? `${c.color}12` : '#fff',
                    color: active ? c.color : '#64748b',
                    transition: 'all .15s',
                  }}
                >
                  <Ic style={{ width: 11, height: 11 }} />
                  {c.label}
                </button>
              )
            })}
          </div>

          <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ fontSize: 10, color: '#94a3b8' }}>Window:</span>
            {[30, 60, 120, 300].map((w) => (
              <button
                key={w}
                onClick={() => { setWindowSize(w); resetZoom() }}
                style={{
                  padding: '4px 8px', border: '1px solid #e2e8f0',
                  borderRadius: 6, fontSize: 10, fontWeight: windowSize === w ? 700 : 500,
                  cursor: 'pointer',
                  background: windowSize === w ? '#2563eb' : '#fff',
                  color: windowSize === w ? '#fff' : '#64748b',
                }}
              >
                {w}s
              </button>
            ))}
          </div>
        </div>

        {/* ── Stats ── */}
        <div style={{ padding: '12px 20px 0', flexShrink: 0 }}>
          <StatsBar values={seriesValues} cfg={cfg} />
        </div>

        {/* ── Chart ── */}
        <div style={{ flex: 1, minHeight: 0, padding: '0 20px 8px', overflow: 'hidden' }}>
          {chartData.length === 0 ? (
            <div style={{ display: 'grid', placeItems: 'center', height: 280, color: '#94a3b8', fontSize: 13 }}>
              No data available
            </div>
          ) : (
            <ResponsiveContainer width="100%" height={340}>
              <LineChart
                data={chartData}
                margin={{ top: 10, right: 20, left: -10, bottom: 0 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
                <XAxis
                  dataKey="ts"
                  tickFormatter={fmtTs}
                  tick={{ fontSize: 10, fill: '#94a3b8' }}
                  tickLine={false}
                  axisLine={{ stroke: '#e2e8f0' }}
                  minTickGap={50}
                />
                <YAxis
                  domain={[yMin, yMax]}
                  tick={{ fontSize: 10, fill: '#94a3b8' }}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(v) => v.toFixed(cfg.decimals)}
                  width={58}
                />
                <Tooltip content={<CustomTooltip metricKey={metricKey} />} cursor={{ stroke: '#cbd5e1', strokeDasharray: '4 2', strokeWidth: 1 }} />

                <Line
                  type="monotone"
                  dataKey="value"
                  stroke={cfg.color}
                  strokeWidth={2}
                  dot={{ r: 2.5, fill: cfg.color, strokeWidth: 0 }}
                  activeDot={{
                    r: 6,
                    fill: cfg.color,
                    stroke: '#fff',
                    strokeWidth: 2,
                    style: { cursor: 'pointer', filter: `drop-shadow(0 0 4px ${cfg.color}66)` },
                    onClick: (_: any, payload: any) => {
                      setSelectedPt(payload?.payload?.raw ?? null)
                    },
                  }}
                  isAnimationActive={false}
                />

                {/* Brush for drag-to-zoom */}
                <Brush
                  dataKey="ts"
                  height={32}
                  stroke="#e2e8f0"
                  fill="#f8fafc"
                  travellerWidth={7}
                  startIndex={brushStart}
                  endIndex={brushEnd}
                  onChange={(r) => {
                    if (r && typeof r.startIndex === 'number' && typeof r.endIndex === 'number') {
                      setBrushStart(r.startIndex)
                      setBrushEnd(r.endIndex)
                    }
                  }}
                  tickFormatter={fmtTs}
                >
                  <LineChart data={chartData}>
                    <Line type="monotone" dataKey="value" stroke={cfg.color} strokeWidth={1} dot={false} isAnimationActive={false} />
                  </LineChart>
                </Brush>
              </LineChart>
            </ResponsiveContainer>
          )}
        </div>

        {/* ── Selected point ── */}
        {selectedPt && (
          <div style={{
            margin: '0 20px 12px',
            padding: '10px 14px',
            border: `1px solid ${cfg.color}33`,
            borderRadius: 8,
            background: `${cfg.color}07`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexShrink: 0,
          }}>
            <div style={{ fontSize: 11 }}>
              <span style={{ color: '#94a3b8' }}>Selected · </span>
              <strong style={{ color: '#0f172a' }}>
                {cfg.label}:{' '}
                {(() => {
                  const v = selectedPt[metricKey] ?? selectedPt[metricKey.replace('_', '')]
                  return typeof v === 'number' ? v.toFixed(cfg.decimals) : '—'
                })()}{' '}
                {cfg.unit}
              </strong>
              <span style={{ color: '#94a3b8', marginLeft: 8, fontSize: 10 }}>
                @ {fmtTs(selectedPt.timestamp)}
              </span>
            </div>
            <button
              onClick={() => setSelectedPt(null)}
              style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer', fontSize: 16, padding: '2px 4px', lineHeight: 1 }}
            >×</button>
          </div>
        )}

        {/* ── Footer ── */}
        <div style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          padding: '10px 20px 14px', borderTop: '1px solid #f1f5f9',
          flexShrink: 0, background: '#fafafa', fontSize: 10, color: '#94a3b8',
        }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <ZoomIn style={{ width: 11, height: 11 }} />
            Drag the brush bar below the chart to zoom into a time range · Click any data point to inspect it
          </span>
          <span>{chartData.length} data points</span>
        </div>
      </div>
    </div>
  )
}

export default GraphMagnifierModal
