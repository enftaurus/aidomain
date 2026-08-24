'use client'

import { useEffect, useRef, useState } from 'react'
import {
  Activity,
  AlertTriangle,
  Cpu,
  Radio,
  Thermometer,
  Waves,
  Zap,
  BarChart3,
  Wind,
  ZoomIn,
  Maximize2,
} from 'lucide-react'
import { esp32Api, type ESP32DataPoint, type ESP32StreamResponse } from '@/lib/api/esp32'
import { GraphMagnifierModal } from '@/components/graph-magnifier-modal'

// ── Types ─────────────────────────────────────────────────────────────────────

interface HardwareStreamProps {
  machineId: number
  machineName?: string
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function clamp(v: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, v))
}

function fmtTime(ts: string) {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  } catch {
    return '--'
  }
}

// ── Mini SVG sparkline ─────────────────────────────────────────────────────────

function Sparkline({
  values,
  color = 'var(--primary)',
  baseline,
}: {
  values: number[]
  color?: string
  baseline?: [number, number]
}) {
  if (!values.length) return null
  const min = Math.min(...values) * 0.95
  const max = Math.max(...values) * 1.05 || 1
  const pts = values
    .map(
      (v, i) =>
        `${(i / Math.max(values.length - 1, 1)) * 100},${100 - ((v - min) / (max - min || 1)) * 100}`
    )
    .join(' ')

  const baseY = baseline
    ? 100 - (((baseline[0] + baseline[1]) / 2 - min) / (max - min || 1)) * 100
    : null

  return (
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="w-full h-full">
      {baseY !== null && (
        <line
          x1="0" x2="100"
          y1={clamp(baseY, 0, 100)} y2={clamp(baseY, 0, 100)}
          stroke="var(--chart-amber)"
          strokeDasharray="2 2"
          opacity={0.5}
        />
      )}
      <polyline
        points={pts}
        fill="none"
        stroke={color}
        strokeWidth="2.5"
        vectorEffect="non-scaling-stroke"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  )
}

// ── Signal card ───────────────────────────────────────────────────────────────

function SignalCard({
  icon: Icon,
  label,
  value,
  unit,
  sub,
  color,
  spark,
  baseline,
  alert,
  onClick,
}: {
  icon: React.ElementType
  label: string
  value: string
  unit: string
  sub?: string
  color: string
  spark: number[]
  baseline?: [number, number]
  alert?: boolean
  onClick?: () => void
}) {
  return (
    <div
      onClick={onClick}
      className={`panel flex flex-col gap-2 p-4 cursor-pointer transition-all hover:border-primary/50 hover:bg-secondary/30 relative group ${alert ? 'border-red-500/50 bg-red-500/5' : ''}`}
      style={{ minWidth: 0 }}
      title={`Click to open magnified high-resolution inspection view for ${label}`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div
            className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0"
            style={{ background: `${color}22` }}
          >
            <Icon className="size-3.5" style={{ color }} />
          </div>
          <span className="text-xs text-muted-foreground font-medium">{label}</span>
        </div>
        {alert ? <AlertTriangle className="size-3.5 text-red-500" /> : <span className="text-[10px] text-primary opacity-0 group-hover:opacity-100 transition-opacity font-semibold">Magnify 🔍</span>}
      </div>

      <div className="flex items-end justify-between gap-2">
        <div>
          <span className="text-2xl font-bold tabular-nums leading-none">{value}</span>
          <span className="text-xs text-muted-foreground ml-1">{unit}</span>
          {sub && <div className="text-xs text-muted-foreground mt-0.5">{sub}</div>}
        </div>
        <div className="h-10 w-24 shrink-0">
          <Sparkline values={spark} color={color} baseline={baseline} />
        </div>
      </div>
    </div>
  )
}

// ── Accel bar ─────────────────────────────────────────────────────────────────

function AccelBar({ axis, value }: { axis: string; value: number }) {
  // ADXL345 range ±16g, display normalised 0..1
  const norm = clamp((value + 16) / 32, 0, 1)
  const color =
    axis === 'X' ? 'var(--primary)' : axis === 'Y' ? 'var(--chart-amber)' : '#34d399'
  return (
    <div className="flex items-center gap-2 text-xs">
      <span className="w-3 font-bold" style={{ color }}>
        {axis}
      </span>
      <div className="flex-1 h-1.5 rounded-full bg-secondary overflow-hidden">
        <div
          className="h-full rounded-full transition-all duration-500"
          style={{ width: `${norm * 100}%`, background: color }}
        />
      </div>
      <span className="w-12 text-right tabular-nums text-muted-foreground">
        {value.toFixed(2)} g
      </span>
    </div>
  )
}

// ── Main component ─────────────────────────────────────────────────────────────

export function HardwareStream({ machineId, machineName }: HardwareStreamProps) {
  const [data, setData] = useState<ESP32StreamResponse | null>(null)
  const [online, setOnline] = useState<boolean | null>(null) // null = loading
  const [lastUpdated, setLastUpdated] = useState<string>('')
  const [magnifierMetric, setMagnifierMetric] = useState<string | null>(null)
  const pollerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  const poll = async () => {
    try {
      const res = await esp32Api.getStream(machineId, 60)
      setData(res)
      setOnline(true)
      setLastUpdated(new Date().toLocaleTimeString())
    } catch {
      setOnline(false)
    }
  }

  useEffect(() => {
    poll()
    pollerRef.current = setInterval(poll, 1000)
    return () => {
      if (pollerRef.current) clearInterval(pollerRef.current)
    }
  }, [machineId])

  // ── Loading state ──────────────────────────────────────────────────────────

  if (online === null) {
    return (
      <div className="panel p-8 flex flex-col items-center gap-3 text-muted-foreground">
        <Radio className="size-6 animate-pulse" />
        <span className="text-sm">Connecting to ESP32 hardware…</span>
      </div>
    )
  }

  // ── Offline state ──────────────────────────────────────────────────────────

  if (!online || !data) {
    return (
      <div className="panel p-8 flex flex-col items-center gap-3">
        <div className="w-12 h-12 rounded-full bg-red-500/10 flex items-center justify-center">
          <Radio className="size-6 text-red-400" />
        </div>
        <div className="text-center">
          <div className="font-semibold">Hardware Offline</div>
          <div className="text-xs text-muted-foreground mt-1">
            ESP32 device is not reachable. Check Wi-Fi / backend connection.
          </div>
        </div>
        <button
          className="button secondary text-xs"
          onClick={poll}
        >
          Retry
        </button>
      </div>
    )
  }

  // ── Derive signals from series ─────────────────────────────────────────────

  const series = data.series
  const latest = series.at(-1)
  const baseline = data.baseline

  // Use actual stored values — 0 is a real measurement (fan stopped), not a dropout.
  // No forward-fill: show the true signal so the graph dips to 0 when the fan stops.
  const rmsHistory     = series.map((d) => d.vibration_rms     ?? 0)
  const rpmHistory     = series.map((d) => d.rpm               ?? 0)
  const tempHistory    = series.map((d) => d.temperature        ?? 0)
  const kurtHistory    = series.map((d) => d.kurtosis           ?? 0)
  const crestHistory   = series.map((d) => d.crest_factor       ?? 0)
  const domFreqHistory = series.map((d) => d.dominant_frequency ?? 0)
  const healthHistory  = series.map((d) => d.health_score       ?? 0)

  const isFanStopped = data.status === 'STOPPED' || (latest?.rpm === 0 && latest?.vibration_rms === 0)

  const liveRms     = rmsHistory.at(-1)     ?? 0
  const liveRpm     = rpmHistory.at(-1)     ?? 0
  const liveTemp    = tempHistory.at(-1)    ?? 0
  const liveKurt    = kurtHistory.at(-1)    ?? 0
  const liveCrest   = crestHistory.at(-1)   ?? 0
  const liveDomFreq = domFreqHistory.at(-1) ?? 0
  const liveHealth  = data.health_score     ?? 0

  // RMS alert threshold
  const rmsAlert = !isFanStopped && liveRms > baseline.rms[1] * 1.3
  const tempAlert = !isFanStopped && liveTemp > baseline.temperature[1] * 1.1
  const kurtAlert = !isFanStopped && liveKurt > 6

  const statusColor =
    data.status === 'RUNNING'
      ? '#22c55e'
      : data.status === 'WARNING'
      ? '#f59e0b'
      : data.status === 'CRITICAL'
      ? '#ef4444'
      : '#64748b'

  return (
    <div className="space-y-4">

      {/* ── Hardware status banner ─────────────────────────────────────────── */}
      <div className="panel p-4 flex items-center justify-between gap-4 flex-wrap">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-full flex items-center justify-center bg-emerald-500/10 border border-emerald-500/30">
            <Cpu className="size-4 text-emerald-400" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="font-semibold text-sm">
                {machineName ?? `Machine ${machineId}`}
              </span>
              <span
                className="text-xs px-2 py-0.5 rounded-full font-medium"
                style={{ background: `${statusColor}22`, color: statusColor }}
              >
                {data.status}
              </span>
            </div>
            <div className="text-xs text-muted-foreground flex items-center gap-1.5 mt-0.5">
              <span
                className="inline-block w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"
              />
              Hardware Connected · ESP32 Fan Rig · Updated {lastUpdated}
            </div>
          </div>
        </div>

        {/* Health score ring */}
        <div className="flex items-center gap-3">
          <div className="text-right">
            <div className="text-xs text-muted-foreground">Health</div>
            <div className="text-2xl font-bold tabular-nums">
              {liveHealth.toFixed(0)}
              <span className="text-sm text-muted-foreground">%</span>
            </div>
          </div>
          <div className="w-12 h-12 shrink-0">
            <Sparkline values={healthHistory} color={liveHealth > 80 ? '#22c55e' : liveHealth > 60 ? '#f59e0b' : '#ef4444'} />
          </div>
        </div>
      </div>

      {/* ── Signal grid ────────────────────────────────────────────────────── */}
      <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
        <SignalCard
          icon={Activity}
          label="Vibration RMS"
          value={liveRms.toFixed(3)}
          unit="mm/s"
          sub={`Baseline ${baseline.rms[0]}–${baseline.rms[1]}`}
          color={rmsAlert ? '#ef4444' : 'var(--primary)'}
          spark={rmsHistory}
          baseline={baseline.rms}
          alert={rmsAlert}
          onClick={() => setMagnifierMetric('vibration_rms')}
        />
        <SignalCard
          icon={Wind}
          label="Fan Speed"
          value={liveRpm.toFixed(0)}
          unit="RPM"
          sub={`Baseline ${baseline.rpm[0]}–${baseline.rpm[1]}`}
          color="var(--primary)"
          spark={rpmHistory}
          baseline={baseline.rpm}
          onClick={() => setMagnifierMetric('rpm')}
        />
        <SignalCard
          icon={Thermometer}
          label="Temperature"
          value={liveTemp.toFixed(1)}
          unit="°C"
          sub={`Baseline ${baseline.temperature[0]}–${baseline.temperature[1]}`}
          color={tempAlert ? '#f59e0b' : '#34d399'}
          spark={tempHistory}
          baseline={baseline.temperature}
          alert={tempAlert}
          onClick={() => setMagnifierMetric('temperature')}
        />
        <SignalCard
          icon={Waves}
          label="Kurtosis"
          value={liveKurt.toFixed(2)}
          unit=""
          sub="Normal < 4"
          color={kurtAlert ? '#ef4444' : 'var(--primary)'}
          spark={kurtHistory}
          alert={kurtAlert}
          onClick={() => setMagnifierMetric('kurtosis')}
        />
        <SignalCard
          icon={BarChart3}
          label="Crest Factor"
          value={liveCrest.toFixed(2)}
          unit=""
          sub="Impulse severity"
          color="#a78bfa"
          spark={crestHistory}
          onClick={() => setMagnifierMetric('crest_factor')}
        />
        <SignalCard
          icon={Zap}
          label="Dominant Freq"
          value={liveDomFreq.toFixed(1)}
          unit="Hz"
          sub="FFT peak bin"
          color="#fb923c"
          spark={domFreqHistory}
          onClick={() => setMagnifierMetric('dominant_frequency')}
        />
      </div>

      {/* ── Graph Inspection Launcher ────────────────────────────────────────── */}
      <div className="panel p-3 flex items-center justify-between gap-4 bg-primary/5 border-primary/20">
        <div className="flex items-center gap-2">
          <Maximize2 className="size-4 text-primary" />
          <span className="text-xs font-semibold">Magnified Graph Inspection</span>
          <span className="text-xs text-muted-foreground hidden sm:inline">• Click any signal card above to inspect x/y axis variations in minute detail</span>
        </div>
        <button
          onClick={() => setMagnifierMetric('vibration_rms')}
          className="text-xs text-primary font-semibold hover:underline flex items-center gap-1"
        >
          <ZoomIn className="size-3" /> Magnify Inspection View →
        </button>
      </div>

      {magnifierMetric && (
        <GraphMagnifierModal
          title={`ESP32 Hardware Stream Inspection`}
          machineId={`M-${String(machineId).padStart(3, '0')}`}
          data={series}
          initialMetric={magnifierMetric}
          onClose={() => setMagnifierMetric(null)}
        />
      )}

      {/* ── Accelerometer raw ──────────────────────────────────────────────── */}
      <div className="panel p-4">
        <div className="panel-header mb-3">
          <div>
            <h2>Accelerometer — ADXL345 Raw Axes</h2>
            <p>3-axis acceleration from sensor · Range ±16 g</p>
          </div>
        </div>
        <div className="space-y-3">
          {(['X', 'Y', 'Z'] as const).map((axis) => {
            const key = `accel_${axis.toLowerCase()}` as 'accel_x' | 'accel_y' | 'accel_z'
            const val = (series.at(-1) as any)?.[key] ?? 0
            return <AccelBar key={axis} axis={axis} value={val} />
          })}
        </div>
        <div className="mt-3 text-xs text-muted-foreground">
          Timestamp: {latest ? fmtTime(latest.timestamp) : '—'} ·{' '}
          {series.length} samples stored
        </div>
      </div>

      {/* ── Recent sample table ───────────────────────────────────────────── */}
      <div className="panel p-4">
        <div className="panel-header mb-3">
          <div>
            <h2>Recent Telemetry Log</h2>
            <p>Last 5 data points from hardware stream</p>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-muted-foreground border-b border-border/50">
                <th className="text-left py-1 pr-3 font-medium">Time</th>
                <th className="text-right py-1 pr-3 font-medium">RPM</th>
                <th className="text-right py-1 pr-3 font-medium">Temp (°C)</th>
                <th className="text-right py-1 pr-3 font-medium">Hum (%)</th>
                <th className="text-right py-1 pr-3 font-medium">RMS (mm/s)</th>
                <th className="text-right py-1 pr-3 font-medium">Kurtosis</th>
                <th className="text-right py-1 pr-3 font-medium">Crest</th>
                <th className="text-right py-1 pr-3 font-medium">Dom Freq (Hz)</th>
                <th className="text-right py-1 font-medium">Health</th>
              </tr>
            </thead>
            <tbody>
              {series.slice(-5).reverse().map((d, i) => (
                <tr key={i} className="border-b border-border/20 hover:bg-secondary/20 transition-colors">
                  <td className="py-1.5 pr-3 font-mono text-muted-foreground">{fmtTime(d.timestamp)}</td>
                  <td className="text-right py-1.5 pr-3 tabular-nums">{d.rpm.toFixed(0)}</td>
                  <td className="text-right py-1.5 pr-3 tabular-nums" style={{ color: d.vibration_rms > baseline.rms[1] ? '#ef4444' : 'inherit' }}>
                    {d.vibration_rms.toFixed(3)}
                  </td>
                  <td className="text-right py-1.5 pr-3 tabular-nums" style={{ color: d.kurtosis > 6 ? '#ef4444' : 'inherit' }}>
                    {d.kurtosis.toFixed(2)}
                  </td>
                  <td className="text-right py-1.5 pr-3 tabular-nums">{d.crest_factor.toFixed(2)}</td>
                  <td className="text-right py-1.5 tabular-nums" style={{ color: d.health_score < 70 ? '#ef4444' : d.health_score < 85 ? '#f59e0b' : '#22c55e' }}>
                    {d.health_score.toFixed(0)}%
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}

export default HardwareStream
