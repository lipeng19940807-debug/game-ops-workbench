import type { DatabaseSync } from 'node:sqlite'
import type { CounterComparison, CounterMetricKey, CounterMetrics, CounterPoint, CounterSummary, VideoSample } from '../shared/model.js'
import { itchMetricKeys, videoMetricKeys } from '../shared/model.js'

export const counterKeys = { itch: itchMetricKeys, 'bilibili-video': videoMetricKeys }
export type CounterPlatform = keyof typeof counterKeys
export const isCounterPlatform = (id: string | undefined): id is CounterPlatform => id === 'itch' || id === 'bilibili-video'
const hour = 3_600_000
const day = 24 * hour
const hourOf = (value: string) => Math.floor(Date.parse(value) / hour)
const priorDate = (date: string) => new Date(Date.parse(date) - day).toISOString().slice(0, 10)
const latestTime = (times: Array<string | null>) => times.reduce<string | null>((latest, time) =>
  time && (!latest || time > latest) ? time : latest, null)

type Row = {
  id: string
  game_id: string
  title: string
  published_at: string | null
  first_sampled_at: string | null
  stat_date: string | null
  sampled_at: string | null
  readings: string | null
}
type Unit = Row & { points: Map<string, Map<number, CounterPoint>> }

function counters(value: string | null): Record<string, unknown> {
  try { return JSON.parse(value ?? '{}') ?? {} } catch { return {} }
}

function measured(samples: Row[], unit: Row, keys: readonly CounterMetricKey[]) {
  const dates = new Map<string, Map<number, CounterPoint>>()
  for (const date of new Set(samples.flatMap(row => row.stat_date ?? []))) {
    const midnight = Date.parse(date + 'T00:00:00+08:00')
    const rows = samples.filter(row => row.stat_date === date && row.sampled_at &&
      Date.parse(row.sampled_at) >= midnight && Date.parse(row.sampled_at) < midnight + day)
    const first = rows[0]?.sampled_at
    if (!first) continue
    const released = Date.parse(unit.published_at ?? '')
    const fromPublication = released >= midnight && released <= Date.parse(first) && first === unit.first_sampled_at
    const fromMidnight = Date.parse(first) < midnight + hour
    const baseline_at = fromPublication ? unit.published_at : fromMidnight ? first : null
    const initial = fromMidnight ? counters(rows[0].readings) : {}
    const previous = new Map<CounterMetricKey, number>()
    const corrected = new Set<CounterMetricKey>()
    const points = new Map<number, CounterPoint>()
    for (const row of rows) {
      const time = row.sampled_at!
      const raw = counters(row.readings)
      const metrics: CounterMetrics = {}
      for (const key of keys) {
        const rawKey = key.replace('_daily_', '_total_')
        const value = raw[rawKey]
        const baseline = fromPublication ? 0 : initial[rawKey]
        const last = previous.get(key)
        if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
          if (last !== undefined && value < last) corrected.add(key)
          previous.set(key, value)
        }
        metrics[key] = baseline_at && (fromPublication || time > baseline_at) && !corrected.has(key) &&
          typeof value === 'number' && Number.isSafeInteger(value) && typeof baseline === 'number' &&
          Number.isSafeInteger(baseline) && baseline >= 0 && value >= baseline ? value - baseline : null
      }
      points.set(hourOf(time), { metrics, sampled_at: time, baseline_at })
    }
    dates.set(date, points)
  }
  return dates
}

export function createDailyCounters(db: DatabaseSync) {
  const videoColumns = new Set(db.prepare('PRAGMA table_info(bilibili_videos)').all().map(row => row.name))
  const columnsReady = videoColumns.has('is_public') && videoColumns.has('first_published_at')
  const readVideos = db.prepare(`
    SELECT v.bvid AS id, gp.game_id, COALESCE(s.title,(
        SELECT title FROM bilibili_video_samples WHERE bvid=v.bvid ORDER BY hour_start DESC LIMIT 1
      ),v.bvid) AS title, ${columnsReady ? 'v.first_published_at' : 'NULL'} AS published_at,
      (SELECT sampled_at FROM bilibili_video_samples WHERE bvid=v.bvid ORDER BY hour_start LIMIT 1) AS first_sampled_at,
      s.stat_date,s.sampled_at,s.metrics_json AS readings
    FROM bilibili_videos v JOIN game_platforms gp ON gp.id=v.binding_id
    JOIN platforms p ON p.id=gp.platform_id
    LEFT JOIN bilibili_video_samples s ON s.bvid=v.bvid AND s.stat_date BETWEEN ? AND ? AND s.sampled_at<=?
    WHERE gp.platform_id='bilibili-video' AND p.enabled=1 AND gp.review_status='live'
      ${columnsReady ? 'AND v.is_public=1' : ''} AND (? IS NULL OR gp.game_id=?)
    ORDER BY v.bvid,s.sampled_at
  `)
  const readItch = db.prepare(`
    SELECT gp.game_id AS id,gp.game_id,'' AS title,NULL AS published_at,NULL AS first_sampled_at,
      h.stat_date,h.sampled_at,h.extra_metrics_json AS readings
    FROM game_platforms gp JOIN platforms p ON p.id=gp.platform_id
    LEFT JOIN hourly_metrics h ON h.game_id=gp.game_id AND h.platform_id=gp.platform_id
      AND h.stat_date BETWEEN ? AND ? AND h.sampled_at<=?
    WHERE gp.platform_id='itch' AND p.enabled=1 AND (? IS NULL OR gp.game_id=?)
    ORDER BY gp.game_id,h.sampled_at
  `)

  return (platform: CounterPlatform, dates: string[], now: Date, gameId: string | null = null) => {
    const keys = counterKeys[platform]
    const primaryKey = keys[0]
    const rows = (platform === 'itch' ? readItch : readVideos)
      .all(priorDate(dates[0]), dates.at(-1)!, now.toISOString(), gameId, gameId) as Row[]
    const byUnit = new Map<string, Row[]>()
    for (const row of rows) {
      const records = byUnit.get(row.id)
      if (records) records.push(row)
      else byUnit.set(row.id, [row])
    }
    const groups = new Map<string, Unit[]>()
    for (const records of byUnit.values()) {
      const last = records.at(-1)!
      const unit = { ...last, points: measured(records, last, keys) }
      const game = groups.get(last.game_id)
      if (game) game.push(unit)
      else groups.set(last.game_id, [unit])
    }
    const point = (unit: Unit, date: string, slot: number) => unit.points.get(date)?.get(slot)
    const poolHour = (units: Unit[], date: string) => Math.max(-1,
      ...units.flatMap(unit => [...(unit.points.get(date)?.keys() ?? [])]))
    const pack = (points: Array<CounterPoint | undefined>): CounterPoint => ({
      metrics: Object.fromEntries(keys.map(key => {
        const values = points.flatMap(p => p?.metrics[key] ?? [])
        return [key, values.length ? values.reduce((sum, value) => sum + value, 0) : null]
      })),
      sampled_at: latestTime(points.map(p => p?.sampled_at ?? null)),
      baseline_at: latestTime(points.map(p => p?.baseline_at ?? null)),
    })
    function compare(units: Unit[], date: string, slot: number): CounterComparison {
      const pairs = units.map(unit => [point(unit, date, slot), point(unit, priorDate(date), slot - 24)] as const)
      const matched = (key: CounterMetricKey) => pairs.filter(([a, b]) => a?.metrics[key] != null && b?.metrics[key] != null)
      const metrics = (direction: 0 | 1) => Object.fromEntries(keys.map(key => {
        const same = matched(key)
        return [key, same.length ? same.reduce((total, pair) => total + pair[direction]!.metrics[key]!, 0) : null]
      }))
      return {
        current: { ...pack(pairs.map(pair => pair[0])), metrics: metrics(0) },
        previous: { ...pack(pairs.map(pair => pair[1])), metrics: metrics(1) },
        counts: Object.fromEntries(keys.map(key => [key, matched(key).length])),
      }
    }
    return new Map(Array.from(groups, ([id, units]) => {
      const selectedHours = new Map(dates.map(date => [date, poolHour(units, date)]))
      const dayPoints = dates.map(date => pack(units.map(unit => point(unit, date, selectedHours.get(date)!))))
      const last = dates.at(-1)!
      const slot = selectedHours.get(last)!
      const metricPoints = (unit: Unit) => dates.map(date => point(unit, date, selectedHours.get(date)!))
      const singles = units.map(unit => {
        const summary = pack(metricPoints(unit))
        return { bvid: unit.id, game_id: id, title: unit.title, ...summary,
          ...(dates.length === 1 && { comparison: compare([unit], last, slot) }) } satisfies VideoSample
      })
      const counter: CounterSummary = {
        sampled_at: latestTime(dayPoints.map(p => p.sampled_at)),
        measured_days: dayPoints.filter(p => p.metrics[primaryKey] != null).length,
        measured_units: singles.filter(item => item.metrics[primaryKey] != null).length,
        total_units: units.length,
        ...(dates.length === 1 && { comparison: compare(units, last, slot) }),
      }
      return [id, {
        counter, metrics: pack(dayPoints).metrics, dayPoints,
        videos: platform === 'bilibili-video' ? singles : [],
        atHour: (date: string, time: string) => pack(units.map(unit => point(unit, date, hourOf(time)))),
        compareHour: (date: string, time: string) => compare(units, date, hourOf(time)),
      }]
    }))
  }
}
