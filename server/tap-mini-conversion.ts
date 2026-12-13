import type { DatabaseSync } from 'node:sqlite'
import type { TapMiniConversionSample } from '../shared/model.js'
import { calendarDate } from './db.js'
import { isTapPositionApp } from './tap-position.js'

const asRecord = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : undefined
const validDate = (value: unknown): value is string => typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value
const validRate = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100
const hour = (time: string) => time.slice(0, 13) + ':00:00.000Z'
const iso = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value ? value : undefined

/** The official mini_conversion request has no platform filter and no verified counts. */
export const tapMiniConversionRequest = (start: string, end: string) =>
  ({ metric: 'mini_conversion', start_date: start, end_date: end } as const)

export interface TapMiniConversionReport {
  appId: string
  sampledAt: string
  points: Array<{ date: string; rawRate: number }>
}

/** Keep only the exact funnel field, never substitute APK install, clicks, PV or device metrics. */
export function tapMiniConversionPoints(result: unknown, start: string, end: string): TapMiniConversionReport['points'] {
  const response = asRecord(result)
  const period = asRecord(response?.period)
  if (!response || response.in_error || response.metric !== 'mini_conversion' ||
      period?.start_date !== start || period.end_date !== end || !Array.isArray(response.series)) return []
  const rates = new Map<string, number | null>()
  for (const point of response.series) {
    const raw = asRecord(point)
    const date = raw?.timestamp
    const rate = asRecord(raw?.values)?.mini_app_start_rate
    if (!validDate(date) || date < start || date > end || !validRate(rate)) continue
    if (!rates.has(date)) rates.set(date, rate)
    else if (rates.get(date) !== rate) rates.set(date, null)
  }
  if (start === end) {
    const rate = rates.get(start)
    if (rate == null) return []
    const precise = asRecord(asRecord(response.summary)?.values)?.mini_app_start_rate
    const highlight = Array.isArray(response.highlights) ?
      response.highlights.find(item => asRecord(item)?.label === '小游戏平均启动率') : undefined
    const label = asRecord(highlight)?.value
    const shown = typeof label === 'string' && /^\d+(?:\.\d+)?%$/.test(label) ? Number(label.slice(0, -1)) : null
    if (validRate(precise) && precise > 0 && shown !== null && Math.abs(precise - shown) < 0.00501 &&
        Math.abs(rate - precise) < 1) return [{ date: start, rawRate: precise }]
    // The CLI emits zero-valued series placeholders while the exact-day summary is blank.
    // Even an explicit zero percent is not safe without a verified positive denominator.
    return rate === 0 ? [{ date: start, rawRate: 0 }] : []
  }
  return [...rates].flatMap(([date, rawRate]) => rawRate === null ? [] : [{ date, rawRate }])
}

export function writeTapMiniConversion(db: DatabaseSync, reports: readonly TapMiniConversionReport[], now = new Date()) {
  const binding = db.prepare("SELECT game_id FROM game_platforms WHERE platform_id='taptap' AND platform_app_id=?")
  const upsert = db.prepare(`INSERT INTO tap_mini_conversion_samples
    (game_id,app_id,stat_date,sampled_at,hour_start,is_final,raw_rate) VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(game_id,app_id,stat_date,sampled_at) DO NOTHING`)
  const prior = db.prepare(`SELECT raw_rate FROM tap_mini_conversion_samples
    WHERE game_id=? AND app_id=? AND stat_date=? AND sampled_at=?`)
  const result = { daily: 0, hourly: 0, unverifiedZero: 0, issues: [] as string[] }
  db.exec('SAVEPOINT tap_mini_conversion_write')
  try {
    for (const report of reports) {
      const sampled = iso(report.sampledAt)
      if (!isTapPositionApp(report.appId) || !sampled || sampled > now.toISOString()) {
        result.issues.push('小游戏转化采样标识或时间无效')
        continue
      }
      const matches = binding.all(report.appId)
      if (matches.length !== 1) {
        result.issues.push(report.appId + ' 小游戏转化绑定不唯一')
        continue
      }
      const gameId = String(matches[0].game_id)
      const observedDate = calendarDate(0, new Date(sampled))
      for (const { date, rawRate } of report.points) {
        if (!validDate(date) || date > observedDate || !validRate(rawRate)) {
          result.issues.push(report.appId + ' 小游戏转化日期或百分率无效')
          continue
        }
        const old = prior.get(gameId, report.appId, date, sampled)
        if (old && old.raw_rate !== rawRate) {
          result.issues.push(report.appId + ' 同时点的小游戏转化率冲突')
          continue
        }
        const h = date === observedDate ? hour(sampled) : null
        if (upsert.run(gameId, report.appId, date, sampled, h, Number(!h), rawRate).changes) {
          result.daily++
          if (h) result.hourly++
          if (rawRate === 0) result.unverifiedZero++
        }
      }
    }
    db.exec('RELEASE tap_mini_conversion_write')
  } catch (error) {
    db.exec('ROLLBACK TO tap_mini_conversion_write; RELEASE tap_mini_conversion_write')
    throw error
  }
  return result
}

type StoredSample = Omit<TapMiniConversionSample, 'is_final' | 'rate' | 'state'> & { is_final: number; raw_rate: number }

export function createTapMiniConversionReader(db: DatabaseSync) {
  const hasTable = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='tap_mini_conversion_samples' AND type='table'").get()
  const match = "EXISTS(SELECT 1 FROM game_platforms p WHERE p.platform_id='taptap' AND p.game_id=s.game_id AND p.platform_app_id=s.app_id) AND " +
    "1=(SELECT COUNT(*) FROM game_platforms p WHERE p.platform_id='taptap' AND p.platform_app_id=s.app_id)"
  function statement(hourly: boolean) {
    return hasTable ? db.prepare(`
      SELECT game_id,app_id,stat_date,sampled_at,hour_start,is_final,raw_rate FROM (
        SELECT s.*, ROW_NUMBER() OVER (PARTITION BY game_id,app_id,${hourly ? 'hour_start' : 'stat_date'} ORDER BY sampled_at DESC) AS rn
        FROM tap_mini_conversion_samples s
        WHERE stat_date BETWEEN ? AND ? AND sampled_at <= ?
          AND ${hourly ? 'hour_start IS NOT NULL' : '(is_final=1 OR stat_date=?)'}
          AND (? IS NULL OR game_id=?) AND ${match}
      ) WHERE rn=1 ORDER BY stat_date,sampled_at,game_id
    `) : undefined
  }
  const daily = statement(false)
  const hours = statement(true)
  const toReading = ({ raw_rate, is_final, ...row }: StoredSample): TapMiniConversionSample => ({
    ...row, is_final: Boolean(is_final), rate: raw_rate > 0 ? raw_rate : null,
    state: raw_rate > 0 ? 'reported' : 'unverified_zero',
  })
  return {
    daily: (start: string, end: string, now: Date, gameId: string | null = null) =>
      ((daily?.all(start, end, now.toISOString(), calendarDate(0, now), gameId, gameId) ?? []) as unknown as StoredSample[]).map(toReading),
    hours: (start: string, end: string, now: Date, gameId: string | null = null) =>
      ((hours?.all(start, end, now.toISOString(), gameId, gameId) ?? []) as unknown as StoredSample[]).map(toReading),
  }
}
