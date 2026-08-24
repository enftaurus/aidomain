'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
  Brush,
  ResponsiveContainer,
  Dot,
} from 'recharts'
import { ZoomIn, ZoomOut, RefreshCw } from 'lucide-react'
import type { Machine, SimMode, Telemetry } from '@/lib/mock-service'
import { stepTelemetry } from '@/lib/mock-service'

type MetricKey = 'rms' | 'temperature' | 'rpm' | 'kurtosis'

type Props = {
  machine: Machine
  mode: SimMode
  metric?: MetricKey
  height?: number
  showControls?: boolean
}

const METRIC_LABELS: Record<MetricKey, string> = {
  rms: 'Vibration RMS',
  temperature: 'Temperature',
  rpm: 'RPM',
  kurtosis: 'Kurtosis',
}
const METRIC_UNITS: Record<MetricKey, string> = {
  rms: 'mm/s',
  temperature: '°C',
  rpm: 'rpm',
  kurtosis: '',
}
const METRIC_COLORS: Record<MetricKey, string> = {
  rms: '#2563eb',
  temperature: '#d97706',
  rpm: '#16a34a',
  kurtosis: '#7c3aed',
}

function getValue(point: Telemetry, metric: MetricKey) {
  return point[metric]
}
function formatValue(value: number, metric: MetricKey) {
  return metric === 'rpm'
    ? value.toFixed(0)
    : value.toFixed(metric === 'temperature' ? 1 : 2)
}
function fmtTime(ts: number) {
  return new Date(ts).toLocaleTimeString([], { minute: '2-digit', second: '2-digit' })
}

/* ── Custom tooltip ─────────────────────────────────────────────────────── */
function CustomTooltip({
  active,
  payload,
  label,
  metric,
}: {
  active?: boolean
  payload?: any[]
  label?: number
  metric: MetricKey
}) {
  if (!active || !payload || !payload.length) return null
  const val = payload[0]?.value as number
  const color = METRIC_COLORS[metric]
  return (
    <div
      style={{
        background: '#fff',
        border: '1px solid #e2e8f0',
        borderRadius: 8,
        padding: '8px 12px',
        boxShadow: '0 4px 16px rgba(0,0,0,.1)',
        fontSize: 12,
        minWidth: 140,
      }}
    >
      <div style={{ color: '#64748b', marginBottom: 4, fontSize: 10 }}>
        {label ? fmtTime(label) : ''}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span style={{ width: 8, height: 8, borderRadius: '50%', background: color, display: 'inline-block' }} />
        <span style={{ color: '#0f172a', fontWeight: 600 }}>
          {formatValue(val, metric)} {METRIC_UNITS[metric]}
        </span>
      </div>
      <div style={{ color: '#64748b', fontSize: 10, marginTop: 3 }}>
        {METRIC_LABELS[metric]}
      </div>
    </div>
  )
}

/* ── Active dot (clickable, highlighted) ─────────────────────────────────── */
function ActiveDot({ cx, cy, payload, onClick, metric }: any) {
  const color = METRIC_COLORS[metric as MetricKey]
  return (
    <circle
      cx={cx}
      cy={cy}
      r={5}
      fill={color}
      stroke="#fff"
      strokeWidth={2}
      style={{ cursor: 'pointer', filter: 'drop-shadow(0 0 4px rgba(37,99,235,.4))' }}
      onClick={() => onClick && onClick(payload)}
    />
  )
}

/* ── Main component ─────────────────────────────────────────────────────── */
export function BklitTimeSeries({
  machine,
  mode,
  metric: initialMetric = 'rms',
  height = 260,
  showControls = true,
}: Props) {
  const [metric, setMetric] = useState<MetricKey>(initialMetric)
  const [range, setRange] = useState<30 | 60 | 120>(60)
  const [series, setSeries] = useState<Telemetry[]>(() => machine.telemetry)
  const [selectedPoint, setSelectedPoint] = useState<Telemetry | null>(null)
  const [brushZoom, setBrushZoom] = useState<{ start: number; end: number } | null>(null)

  // Sync when machine changes
  useEffect(() => {
    setSeries(machine.telemetry)
    setSelectedPoint(null)
    setBrushZoom(null)
  }, [machine.id])

  // Live stream step
  useEffect(() => {
    if (machine.status === 'STOPPED') return
    const timer = window.setInterval(() => {
      setSeries((prev) => {
        const last = prev.at(-1) ?? machine.telemetry.at(-1)!
        const next = stepTelemetry(last, mode)
        return [...prev.slice(-119), next]
      })
    }, 850)
    return () => window.clearInterval(timer)
  }, [machine.id, machine.status, mode])

  const visible = useMemo(() => series.slice(-range), [series, range])

  // Build recharts data
  const chartData = useMemo(
    () =>
      visible.map((pt) => ({
        ts: pt.timestamp,
        value: getValue(pt, metric),
        raw: pt,
      })),
    [visible, metric]
  )

  const latest = chartData.at(-1)?.value ?? 0
  const baseline =
    machine.baseline[
      metric === 'temperature'
        ? 'temperature'
        : metric === 'rpm'
        ? 'rpm'
        : metric === 'kurtosis'
        ? 'kurtosis'
        : 'rms'
    ]
  const baselineMid = (baseline[0] + baseline[1]) / 2

  const color = METRIC_COLORS[metric]

  const yMin = useMemo(() => {
    const vals = chartData.map((d) => d.value)
    const floor =
      metric === 'rpm' ? 1400 : metric === 'temperature' ? 46 : metric === 'rms' ? 0 : 1.5
    return Math.min(floor, ...vals) - (metric === 'rpm' ? 8 : 0.1)
  }, [chartData, metric])

  const yMax = useMemo(() => {
    const vals = chartData.map((d) => d.value)
    const ceiling =
      metric === 'rpm' ? 1530 : metric === 'temperature' ? 82 : metric === 'rms' ? 7 : 11
    return Math.max(ceiling, ...vals) + (metric === 'rpm' ? 8 : 0.15)
  }, [chartData, metric])

  // Brush range indices
  const [brushStartIdx, setBrushStartIdx] = useState<number | undefined>(undefined)
  const [brushEndIdx, setBrushEndIdx] = useState<number | undefined>(undefined)

  const resetZoom = () => {
    setBrushStartIdx(undefined)
    setBrushEndIdx(undefined)
    setSelectedPoint(null)
  }

  const isZoomed =
    brushStartIdx !== undefined &&
    brushEndIdx !== undefined &&
    (brushStartIdx > 0 || brushEndIdx < chartData.length - 1)

  return (
    <div className="live-series-card">
      {/* ── Toolbar ── */}
      <div className="live-series-toolbar">
        <div>
          <div className="eyebrow">Streaming telemetry</div>
          <strong>{METRIC_LABELS[metric]}</strong>
          <span className="live-series-value">
            {formatValue(latest, metric)} {METRIC_UNITS[metric]}
          </span>
        </div>

        {showControls && (
          <div className="live-series-controls" style={{ flexWrap: 'wrap', gap: 6 }}>
            {/* Reset zoom */}
            {isZoomed && (
              <button
                onClick={resetZoom}
                className="button secondary text-xs py-1 px-2"
                title="Reset zoom"
                style={{ display: 'flex', alignItems: 'center', gap: 4 }}
              >
                <RefreshCw style={{ width: 12, height: 12 }} />
                Reset Zoom
              </button>
            )}

            <select
              aria-label="Signal metric"
              value={metric}
              onChange={(e) => {
                setMetric(e.target.value as MetricKey)
                resetZoom()
              }}
              style={{ fontSize: 11 }}
            >
              {(Object.keys(METRIC_LABELS) as MetricKey[]).map((k) => (
                <option key={k} value={k}>
                  {METRIC_LABELS[k]}
                </option>
              ))}
            </select>

            <div className="segmented-control" role="group" aria-label="Chart time range">
              {([30, 60, 120] as const).map((item) => (
                <button
                  key={item}
                  className={range === item ? 'active' : ''}
                  onClick={() => {
                    setRange(item)
                    resetZoom()
                  }}
                >
                  {item}s
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* ── Chart ── */}
      <div style={{ padding: '0 4px 0 0', marginBottom: 4 }}>
        <ResponsiveContainer width="100%" height={height}>
          <AreaChart
            data={chartData}
            margin={{ top: 10, right: 20, left: -10, bottom: 0 }}
          >
            <defs>
              <linearGradient id={`grad-${metric}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor={color} stopOpacity={0.15} />
                <stop offset="95%" stopColor={color} stopOpacity={0.01} />
              </linearGradient>
            </defs>

            <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />

            <XAxis
              dataKey="ts"
              tickFormatter={fmtTime}
              tick={{ fontSize: 10, fill: '#94a3b8' }}
              tickLine={false}
              axisLine={{ stroke: '#e2e8f0' }}
              minTickGap={40}
            />

            <YAxis
              domain={[yMin, yMax]}
              tick={{ fontSize: 10, fill: '#94a3b8' }}
              tickLine={false}
              axisLine={false}
              tickFormatter={(v) => formatValue(v, metric)}
              width={52}
            />

            <Tooltip
              content={<CustomTooltip metric={metric} />}
              cursor={{ stroke: '#cbd5e1', strokeWidth: 1, strokeDasharray: '4 2' }}
            />

            {/* Baseline reference line */}
            <ReferenceLine
              y={baselineMid}
              stroke={METRIC_COLORS.temperature}
              strokeDasharray="4 3"
              strokeOpacity={0.6}
              label={{
                value: `Baseline ${formatValue(baselineMid, metric)}`,
                position: 'insideTopRight',
                fontSize: 9,
                fill: METRIC_COLORS.temperature,
              }}
            />

            <Area
              type="monotone"
              dataKey="value"
              stroke={color}
              strokeWidth={2}
              fill={`url(#grad-${metric})`}
              dot={false}
              activeDot={
                <ActiveDot
                  metric={metric}
                  onClick={(pt: any) => setSelectedPoint(pt?.raw ?? null)}
                />
              }
              isAnimationActive={false}
            />

            {/* Brush for drag-to-zoom */}
            <Brush
              dataKey="ts"
              height={28}
              stroke="#e2e8f0"
              fill="#f8fafc"
              travellerWidth={6}
              startIndex={brushStartIdx}
              endIndex={brushEndIdx}
              onChange={(range) => {
                if (range && typeof range.startIndex === 'number' && typeof range.endIndex === 'number') {
                  setBrushStartIdx(range.startIndex)
                  setBrushEndIdx(range.endIndex)
                }
              }}
              tickFormatter={fmtTime}
            >
              <AreaChart data={chartData}>
                <Area
                  type="monotone"
                  dataKey="value"
                  stroke={color}
                  strokeWidth={1}
                  fill={`url(#grad-${metric})`}
                  dot={false}
                  isAnimationActive={false}
                />
              </AreaChart>
            </Brush>
          </AreaChart>
        </ResponsiveContainer>
      </div>

      {/* ── Selected point callout ── */}
      {selectedPoint && (
        <div
          style={{
            margin: '0 20px 12px',
            padding: '10px 14px',
            border: `1px solid ${color}33`,
            borderRadius: 8,
            background: `${color}08`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <div style={{ fontSize: 11 }}>
            <span style={{ color: '#64748b' }}>Selected point · </span>
            <strong style={{ color: '#0f172a' }}>
              {METRIC_LABELS[metric]}: {formatValue(getValue(selectedPoint, metric), metric)}{' '}
              {METRIC_UNITS[metric]}
            </strong>
            <span style={{ color: '#94a3b8', marginLeft: 8, fontSize: 10 }}>
              @ {fmtTime(selectedPoint.timestamp)}
            </span>
          </div>
          <button
            onClick={() => setSelectedPoint(null)}
            style={{
              background: 'none',
              border: 'none',
              color: '#94a3b8',
              cursor: 'pointer',
              padding: '2px 4px',
              fontSize: 14,
              lineHeight: 1,
            }}
            aria-label="Dismiss"
          >
            ×
          </button>
        </div>
      )}

      {/* ── Footer legend ── */}
      <div className="live-series-footer" style={{ justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span>
            <i className="legend-dot" style={{ background: color, display: 'inline-block', width: 7, height: 7, borderRadius: '50%', marginRight: 4 }} />
            {METRIC_LABELS[metric]}
          </span>
          <span>
            <i className="legend-line" />
            Baseline
          </span>
          <span>{range}s window</span>
        </div>
        <span style={{ fontSize: 10, color: '#64748b', display: 'flex', alignItems: 'center', gap: 4 }}>
          <ZoomIn style={{ width: 11, height: 11 }} />
          Drag the brush below to zoom · Click points to inspect
        </span>
      </div>
    </div>
  )
}

export default BklitTimeSeries
