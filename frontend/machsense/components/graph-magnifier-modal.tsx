'use client'

import { useState, useMemo, useRef } from 'react'
import { X, ZoomIn, Activity, Thermometer, Wind, Waves, BarChart3, Zap, Maximize2 } from 'lucide-react'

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
  vibration_rms: { label: 'Vibration RMS', unit: 'mm/s', color: 'var(--primary)', decimals: 3, icon: Activity },
  rpm: { label: 'Fan Speed RPM', unit: 'RPM', color: '#60a5fa', decimals: 0, icon: Wind },
  temperature: { label: 'Temperature', unit: '°C', color: '#f59e0b', decimals: 1, icon: Thermometer },
  kurtosis: { label: 'Kurtosis', unit: '', color: '#ef4444', decimals: 2, icon: Waves },
  crest_factor: { label: 'Crest Factor', unit: '', color: '#a78bfa', decimals: 2, icon: BarChart3 },
  dominant_frequency: { label: 'Dominant Freq', unit: 'Hz', color: '#fb923c', decimals: 1, icon: Zap },
}

function fmtTs(val: string | number) {
  try {
    const d = typeof val === 'number' ? new Date(val) : new Date(val)
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  } catch {
    return String(val)
  }
}

export function GraphMagnifierModal({
  title = 'Magnified Signal Inspection',
  machineId = 'M-001',
  data,
  initialMetric = 'vibration_rms',
  onClose,
}: GraphMagnifierModalProps) {
  const [metricKey, setMetricKey] = useState<string>(initialMetric)
  const [windowSize, setWindowSize] = useState<number>(60)
  const [tightZoom, setTightZoom] = useState<boolean>(true)
  const [hoverIndex, setHoverIndex] = useState<number | null>(null)
  const svgRef = useRef<SVGSVGElement | null>(null)

  const cfg = METRIC_CONFIGS[metricKey] || METRIC_CONFIGS['vibration_rms']
  const MetricIcon = cfg.icon

  // Slice data based on selected window size
  const visibleData = useMemo(() => {
    if (!data || data.length === 0) return []
    return data.slice(-windowSize)
  }, [data, windowSize])

  // Extract raw numerical values
  const seriesValues = useMemo(() => {
    return visibleData.map((d) => {
      const val = d[metricKey] ?? d[metricKey.replace('_', '')] ?? 0
      return typeof val === 'number' ? val : parseFloat(val) || 0
    })
  }, [visibleData, metricKey])

  // Compute tight Y-axis bounds for minute variation inspection
  const stats = useMemo(() => {
    if (seriesValues.length === 0) return { min: 0, max: 1, mean: 0, delta: 0, latest: 0, yMin: 0, yMax: 1 }
    const minRaw = Math.min(...seriesValues)
    const maxRaw = Math.max(...seriesValues)
    const sum = seriesValues.reduce((a, b) => a + b, 0)
    const mean = sum / seriesValues.length
    const latest = seriesValues.at(-1) ?? 0
    const delta = maxRaw - minRaw

    // Padding calculation
    let yMin = minRaw
    let yMax = maxRaw
    if (tightZoom) {
      const pad = delta === 0 ? (maxRaw === 0 ? 1 : Math.abs(maxRaw) * 0.1) : delta * 0.15
      yMin = minRaw - pad
      yMax = maxRaw + pad
    } else {
      yMin = 0
      yMax = Math.max(maxRaw * 1.2, 1)
    }

    return { min: minRaw, max: maxRaw, mean, delta, latest, yMin, yMax }
  }, [seriesValues, tightZoom])

  // Generate Y-axis tick marks (5 ticks)
  const yTicks = useMemo(() => {
    const ticks = []
    const step = (stats.yMax - stats.yMin) / 4
    for (let i = 0; i <= 4; i++) {
      ticks.push(stats.yMin + step * i)
    }
    return ticks.reverse() // Top to bottom
  }, [stats.yMin, stats.yMax])

  // Generate X-axis tick marks (up to 6 ticks)
  const xTicks = useMemo(() => {
    if (visibleData.length === 0) return []
    const step = Math.max(1, Math.floor(visibleData.length / 5))
    const ticks = []
    for (let i = 0; i < visibleData.length; i += step) {
      ticks.push({ idx: i, label: fmtTs(visibleData[i].timestamp) })
    }
    // Always include latest
    if (ticks.at(-1)?.idx !== visibleData.length - 1) {
      ticks.push({ idx: visibleData.length - 1, label: fmtTs(visibleData.at(-1)!.timestamp) })
    }
    return ticks
  }, [visibleData])

  // SVG polyline points (0..100 scale)
  const points = useMemo(() => {
    if (seriesValues.length < 2) return ''
    const range = stats.yMax - stats.yMin || 1
    return seriesValues
      .map((val, i) => {
        const x = (i / (seriesValues.length - 1)) * 100
        const y = 100 - ((val - stats.yMin) / range) * 100
        return `${x.toFixed(2)},${y.toFixed(2)}`
      })
      .join(' ')
  }, [seriesValues, stats.yMin, stats.yMax])

  // Hover detection handler
  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!svgRef.current || seriesValues.length === 0) return
    const rect = svgRef.current.getBoundingClientRect()
    const mouseX = Math.max(0, Math.min(e.clientX - rect.left, rect.width))
    const ratio = mouseX / rect.width
    const index = Math.round(ratio * (seriesValues.length - 1))
    setHoverIndex(Math.max(0, Math.min(index, seriesValues.length - 1)))
  }

  const activePoint = hoverIndex !== null ? visibleData[hoverIndex] : visibleData.at(-1)
  const activeValue = hoverIndex !== null ? seriesValues[hoverIndex] : stats.latest

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal max-w-4xl w-full max-h-[92vh] flex flex-col overflow-hidden bg-card border border-border shadow-2xl rounded-2xl">
        {/* ── Modal Header ── */}
        <div className="modal-header shrink-0 p-4 border-b border-border flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl flex items-center justify-center bg-primary/10 border border-primary/20">
              <ZoomIn className="size-5 text-primary" />
            </div>
            <div>
              <div className="eyebrow flex items-center gap-2">
                <span>{machineId}</span>
                <span>•</span>
                <span className="text-primary font-semibold">MAGNIFIED SIGNAL INSPECTOR</span>
              </div>
              <h2 className="text-lg font-bold flex items-center gap-2">
                {title} — <span style={{ color: cfg.color }}>{cfg.label}</span>
              </h2>
            </div>
          </div>
          <button className="icon-button" onClick={onClose} aria-label="Close dialog">
            <X className="size-5" />
          </button>
        </div>

        {/* ── Modal Body ── */}
        <div className="overflow-y-auto flex-1 p-5 space-y-5">
          {/* Controls Bar: Metric selector & Zoom toggles */}
          <div className="flex items-center justify-between gap-4 flex-wrap bg-secondary/20 p-3 rounded-xl border border-border/50">
            {/* Metric buttons */}
            <div className="flex items-center gap-1.5 flex-wrap">
              {Object.entries(METRIC_CONFIGS).map(([key, item]) => {
                const Icon = item.icon
                const active = metricKey === key
                return (
                  <button
                    key={key}
                    onClick={() => setMetricKey(key)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all ${
                      active
                        ? 'bg-primary text-primary-foreground shadow-md'
                        : 'bg-secondary/40 hover:bg-secondary/80 text-muted-foreground'
                    }`}
                  >
                    <Icon className="size-3.5" />
                    <span>{item.label}</span>
                  </button>
                )
              })}
            </div>

            {/* Time Window & Zoom Toggles */}
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-1 bg-background p-1 rounded-lg border border-border text-xs">
                <span className="text-muted-foreground px-1.5 text-[11px]">Window:</span>
                {[15, 30, 60, 120].map((sec) => (
                  <button
                    key={sec}
                    onClick={() => setWindowSize(sec)}
                    className={`px-2 py-0.5 rounded font-medium transition-colors ${
                      windowSize === sec ? 'bg-secondary text-foreground' : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {sec}s
                  </button>
                ))}
              </div>

              <button
                onClick={() => setTightZoom(!tightZoom)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all ${
                  tightZoom
                    ? 'bg-amber-500/10 border-amber-500/40 text-amber-400'
                    : 'bg-secondary/40 border-border text-muted-foreground'
                }`}
              >
                {tightZoom ? '🔍 Tight Zoom (Minute Variations)' : '📐 Full Baseline View'}
              </button>
            </div>
          </div>

          {/* KPI Statistics Snapshot Bar */}
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            <div className="panel p-3 border-border/60 bg-secondary/10">
              <div className="text-[11px] text-muted-foreground font-medium uppercase">Active Reading</div>
              <div className="text-xl font-bold tabular-nums mt-0.5" style={{ color: cfg.color }}>
                {activeValue.toFixed(cfg.decimals)} <span className="text-xs text-muted-foreground font-normal">{cfg.unit}</span>
              </div>
            </div>
            <div className="panel p-3 border-border/60 bg-secondary/10">
              <div className="text-[11px] text-muted-foreground font-medium uppercase">Window Minimum</div>
              <div className="text-xl font-bold tabular-nums mt-0.5 text-blue-400">
                {stats.min.toFixed(cfg.decimals)} <span className="text-xs text-muted-foreground font-normal">{cfg.unit}</span>
              </div>
            </div>
            <div className="panel p-3 border-border/60 bg-secondary/10">
              <div className="text-[11px] text-muted-foreground font-medium uppercase">Window Maximum</div>
              <div className="text-xl font-bold tabular-nums mt-0.5 text-red-400">
                {stats.max.toFixed(cfg.decimals)} <span className="text-xs text-muted-foreground font-normal">{cfg.unit}</span>
              </div>
            </div>
            <div className="panel p-3 border-border/60 bg-secondary/10">
              <div className="text-[11px] text-muted-foreground font-medium uppercase">Average Mean</div>
              <div className="text-xl font-bold tabular-nums mt-0.5 text-emerald-400">
                {stats.mean.toFixed(cfg.decimals)} <span className="text-xs text-muted-foreground font-normal">{cfg.unit}</span>
              </div>
            </div>
            <div className="panel p-3 border-border/60 bg-secondary/10">
              <div className="text-[11px] text-muted-foreground font-medium uppercase">Peak-to-Peak Delta</div>
              <div className="text-xl font-bold tabular-nums mt-0.5 text-purple-400">
                {stats.delta.toFixed(cfg.decimals + 1)} <span className="text-xs text-muted-foreground font-normal">{cfg.unit}</span>
              </div>
            </div>
          </div>

          {/* High-Precision Interactive Graph Canvas */}
          <div className="panel p-4 bg-background border-border shadow-inner relative">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-semibold text-muted-foreground flex items-center gap-1.5">
                <Maximize2 className="size-3.5 text-primary" />
                HIGH-RESOLUTION TIME-SERIES CANVASES · {visibleData.length} samples
              </span>
              {activePoint && (
                <span className="text-xs font-mono px-2.5 py-1 rounded bg-secondary/80 border border-border text-foreground">
                  Timestamp: <strong>{fmtTs(activePoint.timestamp)}</strong> | {cfg.label}: <strong style={{ color: cfg.color }}>{activeValue.toFixed(cfg.decimals)} {cfg.unit}</strong>
                </span>
              )}
            </div>

            {/* SVG Plot Container with Axis Labels */}
            <div className="relative flex items-stretch h-[280px] select-none">
              {/* Y-Axis Numerical Labels */}
              <div className="w-16 shrink-0 flex flex-col justify-between text-[11px] font-mono text-muted-foreground pr-2 text-right border-r border-border/50 py-1">
                {yTicks.map((val, idx) => (
                  <span key={idx} className="tabular-nums">
                    {val.toFixed(cfg.decimals)}
                  </span>
                ))}
              </div>

              {/* SVG Canvas Area */}
              <div className="flex-1 relative overflow-hidden ml-2">
                {/* Horizontal Gridlines */}
                <div className="absolute inset-0 flex flex-col justify-between pointer-events-none py-1">
                  {[0, 1, 2, 3, 4].map((i) => (
                    <div key={i} className="border-b border-border/30 w-full" />
                  ))}
                </div>

                {/* SVG Curve & Hover Crosshair */}
                <svg
                  ref={svgRef}
                  viewBox="0 0 100 100"
                  preserveAspectRatio="none"
                  className="absolute inset-0 w-full h-full cursor-crosshair"
                  onMouseMove={handleMouseMove}
                  onMouseLeave={() => setHoverIndex(null)}
                >
                  {/* Subtle Gradient Fill under curve */}
                  <defs>
                    <linearGradient id="magnifierGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={cfg.color} stopOpacity="0.25" />
                      <stop offset="100%" stopColor={cfg.color} stopOpacity="0.0" />
                    </linearGradient>
                  </defs>

                  {points && (
                    <>
                      <polygon
                        points={`0,100 ${points} 100,100`}
                        fill="url(#magnifierGrad)"
                      />
                      <polyline
                        points={points}
                        fill="none"
                        stroke={cfg.color}
                        strokeWidth="2.5"
                        vectorEffect="non-scaling-stroke"
                        strokeLinejoin="round"
                        strokeLinecap="round"
                      />
                    </>
                  )}

                  {/* Interactive Hover Vertical Line & Marker */}
                  {hoverIndex !== null && seriesValues.length > 0 && (() => {
                    const hX = (hoverIndex / (seriesValues.length - 1)) * 100
                    const hVal = seriesValues[hoverIndex]
                    const range = stats.yMax - stats.yMin || 1
                    const hY = 100 - ((hVal - stats.yMin) / range) * 100
                    return (
                      <g>
                        <line
                          x1={hX}
                          x2={hX}
                          y1="0"
                          y2="100"
                          stroke="var(--foreground)"
                          strokeDasharray="2 2"
                          strokeWidth="1.5"
                          vectorEffect="non-scaling-stroke"
                          opacity="0.75"
                        />
                        <circle
                          cx={hX}
                          cy={hY}
                          r="4"
                          fill={cfg.color}
                          stroke="#ffffff"
                          strokeWidth="2"
                          vectorEffect="non-scaling-stroke"
                        />
                      </g>
                    )
                  })()}
                </svg>
              </div>
            </div>

            {/* X-Axis Timestamps */}
            <div className="flex items-center justify-between text-[11px] font-mono text-muted-foreground mt-2 pl-16 pr-2 border-t border-border/50 pt-1.5">
              {xTicks.map((tick, i) => (
                <span key={i} className="tabular-nums">
                  {tick.label}
                </span>
              ))}
            </div>
          </div>
        </div>

        {/* ── Modal Footer ── */}
        <div className="modal-actions p-4 border-t border-border bg-secondary/10 flex items-center justify-between">
          <div className="text-xs text-muted-foreground flex items-center gap-2">
            <span className="inline-block w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
            Hover cursor over graph to inspect minute decimal variations at any timestamp
          </div>
          <button className="button secondary text-xs px-4" onClick={onClose}>
            Close Inspector
          </button>
        </div>
      </div>
    </div>
  )
}

export default GraphMagnifierModal
