import type { DatabaseSync } from 'node:sqlite'
import type {
  TapPositionComparison, TapPositionCounts, TapPositionCoverage, TapPositionReading, TapPositionSide, TapPositionView,
} from '../shared/model.js'

const beijingDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' })
const statDate = (date: Date) => beijingDate.format(date)
const hour = (iso: string) => iso.slice(0, 13) + ':00:00.000Z'
const validDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v
const validCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
const optionalTime = (v: unknown) => typeof v === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(v) && validDate(v.slice(0, 10)) &&
  Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : null
const record = (v: unknown) => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null

export const isTapPositionApp = (id: unknown): id is string => typeof id === 'string' && /^\d{1,24}$/.test(id)
export const sameTapPositionCoverage = (a: TapPositionReading, b: TapPositionReading) =>
  a.game_id === b.game_id && a.app_id === b.app_id && a.coverage !== 'none' && a.coverage === b.coverage &&
  a.android.status === b.android.status && a.ios.status === b.ios.status
export const isCompleteTapPosition = (row: Pick<TapPositionReading, 'coverage' | 'android' | 'ios'>) =>
  row.coverage !== 'none' && row.android.status !== 'missing' && row.ios.status !== 'missing'

function sideInput(input: unknown, sampled: string): TapPositionSide | null {
  const side = record(input)
  if (!side || !['available', 'missing', 'not_applicable'].includes(String(side.status))) return null
  const sampledAt = side.sampledAt === undefined ? null : optionalTime(side.sampledAt)
  // Do not combine separately captured endpoints across hourly sampling boundaries.
  if (side.sampledAt !== undefined && (!sampledAt || sampledAt > sampled || hour(sampledAt) !== hour(sampled))) return null
  const timestamp = sampledAt ? { sampled_at: sampledAt } : {}
  if (side.status === 'available') {
    if (!validCount(side.impressions) || !validCount(side.clicks)) return null
    return { status: 'available', impressions: side.impressions, clicks: side.clicks, ...timestamp }
  }
  if (side.impressions != null || side.clicks != null) return null
  if (side.status === 'missing') return { status: 'missing', impressions: null, clicks: null, ...timestamp }
  if (typeof side.evidence !== 'string' || !side.evidence.trim() || side.evidence.length > 240) return null
  return { status: 'not_applicable', impressions: null, clicks: null, evidence: side.evidence.trim(), ...timestamp }
}

/** Apply only explicit endpoint slices of TapTap's same-batch position report. No defaults or estimates. */
export function writeTapPosition(db: DatabaseSync, reports: unknown, now = new Date(), mode: 'both' | 'daily' | 'hourly' = 'both') {
  if (!Array.isArray(reports) || !Number.isFinite(now.getTime()) || !['both', 'daily', 'hourly'].includes(mode)) {
    throw new Error('TapTap 展示位报表无效')
  }
  const result = { daily: 0, hourly: 0, skipped: 0, games: [] as Array<{ appId: string; gameId: string }>,
    issues: [] as Array<{ appId: string | null; date?: string; reason: string }> }
  const issue = (appId: string | null, reason: string, date?: string) => {
    result.skipped++
    result.issues.push({ appId, ...(date && { date }), reason })
  }
  const matched = db.prepare("SELECT game_id FROM game_platforms WHERE platform_id='taptap' AND platform_app_id=?")
  const prior = db.prepare(`SELECT daily,hour_start,android_json,ios_json FROM tap_position_samples
    WHERE game_id=? AND app_id=? AND stat_date=? AND sampled_at=?`)
  const write = db.prepare(`
    INSERT INTO tap_position_samples(game_id,app_id,stat_date,sampled_at,hour_start,is_final,daily,android_json,ios_json)
    VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(game_id,app_id,stat_date,sampled_at) DO UPDATE SET
      daily=MAX(tap_position_samples.daily,excluded.daily),
      hour_start=COALESCE(tap_position_samples.hour_start,excluded.hour_start)
    WHERE excluded.daily > tap_position_samples.daily OR
      (tap_position_samples.hour_start IS NULL AND excluded.hour_start IS NOT NULL)
  `)
  const games = new Map<string, string>()
  db.exec('SAVEPOINT tap_position_write')
  try {
    for (const report of reports) {
      const input = record(report)
      const appId = isTapPositionApp(input?.appId) ? input.appId : null
      const sampled = optionalTime(input?.sampledAt)
      if (!input || !appId || !sampled || sampled > now.toISOString() || !Array.isArray(input.points)) {
        issue(appId, '应用 ID、采样时间或报表结构无效'); continue
      }
      const matches = matched.all(appId)
      if (matches.length !== 1) { issue(appId, matches.length ? '应用绑定有歧义' : '未找到应用绑定'); continue }
      const gameId = String(matches[0].game_id)
      const observedDate = statDate(new Date(sampled))
      const seen = new Map<string, readonly [string, string] | null>()
      for (const raw of input.points) {
        const point = record(raw)
        const date = point?.date
        if (!point || !validDate(date) || date > observedDate || (mode === 'hourly' && date !== observedDate)) {
          issue(appId, '统计日或小时档无效', validDate(date) ? date : undefined); continue
        }
        const android = sideInput(point.android, sampled)
        const ios = sideInput(point.ios, sampled)
        if (!android || !ios) {
          issue(appId, '缺少明确端状态、计数无效或采样时间跨小时', date)
          seen.set(date, null)
          continue
        }
        const sides = [JSON.stringify(android), JSON.stringify(ios)] as const
        if (seen.has(date)) {
          const first = seen.get(date)
          if (first && (first[0] !== sides[0] || first[1] !== sides[1])) {
            issue(appId, '同批统计日出现冲突', date)
            seen.set(date, null)
          }
        } else seen.set(date, sides)
      }
      for (const [date, sides] of seen) {
        if (!sides) continue
        const h = mode !== 'daily' && date === observedDate ? hour(sampled) : null
        const daily = Number(mode !== 'hourly')
        const old = prior.get(gameId, appId, date, sampled)
        if (old && (old.android_json !== sides[0] || old.ios_json !== sides[1])) {
          issue(appId, '同一采样时刻的两端读数冲突', date); continue
        }
        if (write.run(gameId, appId, date, sampled, h, Number(date !== observedDate), daily, ...sides).changes) {
          if (daily && !old?.daily) result.daily++
          if (h && !old?.hour_start) result.hourly++
        }
        if (sides.some(side => side.includes('"status":"available"'))) games.set(appId, gameId)
      }
    }
    db.exec('RELEASE tap_position_write')
  } catch (error) {
    db.exec('ROLLBACK TO tap_position_write; RELEASE tap_position_write')
    throw error
  }
  result.games = [...games].map(([appId, gameId]) => ({ appId, gameId }))
  return result
}

type Row = Omit<TapPositionReading, keyof TapPositionCounts | 'coverage' | 'is_final' | 'android' | 'ios'> &
  { android_json: string; ios_json: string; is_final: number }
export function tapPositionCounts(rows: Array<{ impressions: number | null; clicks: number | null }>): TapPositionCounts {
  const measured = rows.filter(item => item.impressions != null && item.clicks != null)
  if (!measured.length) return { impressions: null, clicks: null, ctr: null }
  const impressions = measured.reduce((sum, item) => sum + item.impressions!, 0)
  const clicks = measured.reduce((sum, item) => sum + item.clicks!, 0)
  return { impressions, clicks, ctr: impressions > 0 ? clicks / impressions * 100 : null }
}
function verifiedCtr(
  rows: Array<{ impressions: number | null; clicks: number | null }>, complete: boolean,
): TapPositionCounts {
  const counts = tapPositionCounts(rows)
  return complete ? counts : { ...counts, ctr: null }
}
function toReading(row: Row): TapPositionReading {
  const { android_json, ios_json, is_final, ...rest } = row
  const android = JSON.parse(android_json) as TapPositionSide
  const ios = JSON.parse(ios_json) as TapPositionSide
  const coverage: TapPositionCoverage = android.status === 'available' ? ios.status === 'available' ? 'android+ios' : 'android'
    : ios.status === 'available' ? 'ios' : 'none'
  return { ...rest, android, ios, coverage, is_final: Boolean(is_final),
    ...verifiedCtr([android, ios], isCompleteTapPosition({ coverage, android, ios })) }
}

export function createTapPositionReader(db: DatabaseSync) {
  const hasTable = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='tap_position_samples'").get()
  const match = "EXISTS(SELECT 1 FROM game_platforms p WHERE p.platform_id='taptap' AND p.game_id=s.game_id AND p.platform_app_id=s.app_id) AND " +
    "1=(SELECT COUNT(*) FROM game_platforms p WHERE p.platform_id='taptap' AND p.platform_app_id=s.app_id)"
  function query(kind: 'daily' | 'hourly') {
    return hasTable ? db.prepare(`
      SELECT game_id,app_id,stat_date,sampled_at,hour_start,is_final,android_json,ios_json FROM (
        SELECT s.*, ROW_NUMBER() OVER (PARTITION BY game_id,app_id,${kind === 'daily' ? 'stat_date' : 'hour_start'} ORDER BY sampled_at DESC) AS rn
        FROM tap_position_samples s
        WHERE stat_date BETWEEN ? AND ? AND sampled_at <= ?
          AND ${kind === 'daily' ? 'daily=1 AND (is_final=1 OR stat_date=?)' : 'hour_start IS NOT NULL'}
          AND (? IS NULL OR game_id=?) AND ${match}
      ) WHERE rn=1 ORDER BY stat_date,sampled_at,game_id
    `) : undefined
  }
  const dailyQuery = query('daily')
  const hourlyQuery = query('hourly')
  return {
    daily: (start: string, end: string, now: Date, gameId: string | null = null) =>
      ((dailyQuery?.all(start, end, now.toISOString(), statDate(now), gameId, gameId) ?? []) as unknown as Row[]).map(toReading),
    hours: (start: string, end: string, now: Date, gameId: string | null = null) =>
      ((hourlyQuery?.all(start, end, now.toISOString(), gameId, gameId) ?? []) as unknown as Row[]).map(toReading),
  }
}

const priorDate = (date: string) => new Date(Date.parse(date + 'T00:00:00Z') - 86_400_000).toISOString().slice(0, 10)
const samePriorHour = (at: string) => new Date(Date.parse(at) - 86_400_000).toISOString()

export function compareTapPosition(current: TapPositionReading, previous: TapPositionReading,
  basis: TapPositionComparison['basis'] = 'same-hour'): TapPositionComparison | null {
  if (!sameTapPositionCoverage(current, previous) || priorDate(current.stat_date) !== previous.stat_date) return null
  if (basis === 'same-hour') {
    if (!current.hour_start || !previous.hour_start || samePriorHour(current.hour_start) !== previous.hour_start) return null
  } else if (!current.is_final || !previous.is_final) return null
  const complete = isCompleteTapPosition(current) && isCompleteTapPosition(previous)
  return {
    basis, hour_start: basis === 'same-hour' ? current.hour_start : null,
    current: { ...verifiedCtr([current], complete), sampled_at: current.sampled_at },
    previous: { ...verifiedCtr([previous], complete), sampled_at: previous.sampled_at },
    comparable_games: 1, coverage_complete: complete,
  }
}

export function summarizeTapPosition(readings: TapPositionReading[], expected: number): TapPositionView {
  const totalDays = Math.max(expected, readings.length)
  const side = (key: 'android' | 'ios') => {
    const sides = readings.map(item => item[key])
    const available = sides.filter(item => item.status === 'available').length
    const not_applicable = sides.filter(item => item.status === 'not_applicable').length
    return { ...tapPositionCounts(sides), available, not_applicable, missing: totalDays - available - not_applicable }
  }
  const measured = readings.filter(row => row.coverage !== 'none').length
  const complete = readings.filter(isCompleteTapPosition).length
  return {
    ...verifiedCtr(readings, complete === measured), android: side('android'), ios: side('ios'), expected: totalDays,
    measured, complete,
    dual: readings.filter(row => row.coverage === 'android+ios').length,
    android_only: readings.filter(row => row.coverage === 'android').length,
    ios_only: readings.filter(row => row.coverage === 'ios').length,
    sampled_at: readings.map(row => row.sampled_at).sort().at(-1) ?? null,
  }
}

/** Compare only union totals for comparable game/endpoint cohorts in one live hour (or two finished days). */
export function summarizeTapPositionComparisons(eligible: TapPositionComparison[]): TapPositionComparison | undefined {
  if (!eligible.length) return
  const newestHour = eligible.map(row => row.hour_start).filter(Boolean).sort().at(-1) ?? null
  const rows = eligible.filter(row => row.hour_start === newestHour)
  const complete = rows.every(row => row.coverage_complete)
  return { basis: rows[0].basis, hour_start: newestHour, comparable_games: rows.length, coverage_complete: complete,
    current: { ...verifiedCtr(rows.map(row => row.current), complete), sampled_at: rows.map(row => row.current.sampled_at).sort().at(-1)! },
    previous: { ...verifiedCtr(rows.map(row => row.previous), complete), sampled_at: rows.map(row => row.previous.sampled_at).sort().at(-1)! } }
}

export function groupTapPositionView(
  daily: TapPositionReading[], past: TapPositionReading[], expected: number,
  basis?: TapPositionComparison['basis'], currentAnchor?: string,
  legacy?: TapPositionView['legacy'],
): TapPositionView {
  const result = { ...summarizeTapPosition(daily, expected), ...(legacy && { legacy }), ...(daily.length === 1 && { reading: daily[0] }) }
  if (!basis) return result
  const previousByGame = new Map(past.map(row => [row.game_id + (basis === 'same-hour' ? row.hour_start : ''), row]))
  const comparisons = daily.flatMap(row => {
    const current = basis === 'same-hour' ? row.hour_start : null
    if (basis === 'same-hour' && (!current || (currentAnchor && current !== currentAnchor))) return []
    const previous = previousByGame.get(row.game_id + (current ? samePriorHour(current) : ''))
    const result = previous && compareTapPosition(row, previous, basis)
    return result ? [result] : []
  })
  const comparison = summarizeTapPositionComparisons(comparisons)
  return comparison ? { ...result, comparison } : result
}
