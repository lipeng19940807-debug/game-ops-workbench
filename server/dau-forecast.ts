import type { DatabaseSync } from 'node:sqlite'
import { calendarDate } from './db.js'
import { currentTapDbApp, hasTapDbTable } from './tapdb-dau.js'

const dayMinutes = 24 * 60
const minute = 60_000
const dayStart = (date: string) => Date.parse(date + 'T00:00:00+08:00')
const minuteOfDay = (sampledAt: string, date: string) => (Date.parse(sampledAt) - dayStart(date)) / minute

type Observation = { sampledAt: string; dau: number }
type HistoryDay = { statDate: string; finalDau: number; sampledAt: string | null; dau: number | null }
type CurrentRow = Observation & {
  gameId: string
  appId: string
  gameName: string
  platformId: 'taptap'
  statDate: string
  currentEstimate: number | null
}

export type ForecastInput = CurrentRow & {
  baseline: number
  minEstimate: number
  maxEstimate: number
  intraday: Observation[]
  history: HistoryDay[]
}

function weightedMean(samples: { value: number; weight: number }[]) {
  const weight = samples.reduce((sum, sample) => sum + sample.weight, 0)
  return weight ? samples.reduce((sum, sample) => sum + sample.value * sample.weight, 0) / weight : 0
}

function estimate(row: CurrentRow, intraday: Observation[], history: HistoryDay[]): ForecastInput {
  const elapsed = minuteOfDay(row.sampledAt, row.statDate)
  const remaining = dayMinutes - elapsed
  const shareLeft = remaining / dayMinutes
  const recentFinal = weightedMean(history.slice(0, 7).map(({ finalDau }, index) => ({
    value: finalDau, weight: 0.75 ** index,
  })))
  // Clock-only projection shrinks toward the game's recent level and has a bounded early-day slope.
  const paceGain = row.dau * Math.min(3, remaining / Math.max(360, elapsed))
  const historyGain = recentFinal * shareLeft
  const fallback = history.length ? paceGain * 0.65 + historyGain * 0.35 : paceGain

  const matched = history.flatMap((day, index) => {
    if (day.sampledAt === null || day.dau === null) return []
    const priorElapsed = minuteOfDay(day.sampledAt, day.statDate)
    return [{
      value: (day.finalDau - day.dau) * remaining / (dayMinutes - priorElapsed),
      weight: 0.9 ** index * Math.max(0.25, 1 - Math.abs(elapsed - priorElapsed) / 160),
    }]
  })
  const matchWeight = Math.min(0.8, matched.length / (matched.length + 2))
  const expectedGain = fallback * (1 - matchWeight) + weightedMean(matched) * matchWeight

  // Recent observed momentum is deliberately secondary to the historical estimate.
  const previous = intraday.find(sample => {
    const interval = elapsed - minuteOfDay(sample.sampledAt, row.statDate)
    return interval >= 45 && interval <= 180 && sample.dau <= row.dau
  })
  const recentRate = previous
    ? (row.dau - previous.dau) / (elapsed - minuteOfDay(previous.sampledAt, row.statDate))
    : null
  const gain = recentRate === null ? expectedGain
    : 0.85 * expectedGain + 0.15 * Math.min(expectedGain * 2, recentRate * remaining)
  const baseline = Math.min(Number.MAX_SAFE_INTEGER, Math.round(row.dau + gain))
  const maxEstimate = Math.min(Number.MAX_SAFE_INTEGER, row.dau + Math.ceil(Math.max(
    2 * gain,
    1.5 * weightedMean(matched),
    (recentFinal + 3) * shareLeft,
  )))

  return { ...row, baseline, minEstimate: row.dau, maxEstimate, intraday, history }
}

export function getForecastInputs(db: DatabaseSync, now = new Date(), gameId?: string): ForecastInput[] {
  if (!hasTapDbTable(db, 'daily') || !hasTapDbTable(db, 'hourly')) return []
  const today = calendarDate(0, now)
  const oldest = calendarDate(-14, now)
  const nowIso = now.toISOString()
  const gameFilter = gameId === undefined ? '' : 'AND m.game_id = ?'
  const rows = db.prepare(`
    SELECT m.game_id AS gameId, m.app_id AS appId, g.name AS gameName, 'taptap' AS platformId, m.stat_date AS statDate,
      m.dau, m.estimated_dau AS currentEstimate, h.sampled_at AS sampledAt
    FROM tapdb_account_daily m JOIN games g ON g.id = m.game_id
    JOIN tapdb_account_hourly h ON h.game_id = m.game_id AND h.app_id = m.app_id AND h.stat_date = m.stat_date
    WHERE m.stat_date = ? AND m.is_final = 0 AND ${currentTapDbApp('m')} ${gameFilter}
      AND h.dau = m.dau AND h.sampled_at = m.sampled_at AND h.sampled_at <= ?
    ORDER BY m.game_id
  `).all(today, ...(gameId === undefined ? [] : [gameId]), nowIso) as unknown as CurrentRow[]
  const daily = db.prepare(`
    SELECT stat_date AS statDate, dau AS finalDau
    FROM tapdb_account_daily
    WHERE game_id = ? AND app_id = ?
      AND stat_date >= ? AND stat_date < ? AND is_final = 1 AND dau >= 0
    ORDER BY stat_date DESC
  `)
  const hourly = db.prepare(`
    SELECT sampled_at AS sampledAt, dau, stat_date AS statDate
    FROM tapdb_account_hourly WHERE game_id = ? AND app_id = ? AND hour_start >= ?
      AND stat_date >= ? AND stat_date <= ? AND dau >= 0 AND sampled_at <= ?
    ORDER BY sampled_at DESC
  `)
  const firstHour = new Date(dayStart(oldest)).toISOString()
  return rows.filter(row => {
    const elapsed = minuteOfDay(row.sampledAt, today)
    return Number.isSafeInteger(row.dau) && elapsed >= 0 && elapsed < dayMinutes
  }).map(row => {
    const raw = hourly.all(row.gameId, row.appId, firstHour, oldest, today, nowIso) as unknown as (Observation & { statDate: string })[]
    const elapsed = minuteOfDay(row.sampledAt, today)
    const slots = new Map<string, Observation>()
    for (const { statDate, sampledAt, dau } of raw) {
      if (statDate === today || slots.has(statDate)) continue
      const priorElapsed = minuteOfDay(sampledAt, statDate)
      if (priorElapsed >= 0 && priorElapsed < dayMinutes && priorElapsed >= elapsed - 120
          && (priorElapsed <= elapsed || Math.floor(priorElapsed / 60) === Math.floor(elapsed / 60) && priorElapsed - elapsed <= 15)) {
        slots.set(statDate, { sampledAt, dau })
      }
    }
    const days = daily.all(row.gameId, row.appId, oldest, today) as unknown as { statDate: string; finalDau: number }[]
    const history = days.map(day => {
      const sample = slots.get(day.statDate)
      return { ...day, ...(sample && sample.dau <= day.finalDau ? sample : { sampledAt: null, dau: null }) }
    })
    const intraday = raw.filter(sample => sample.statDate === today)
      .map(({ sampledAt, dau }) => ({ sampledAt, dau }))
    return estimate(row, intraday, history)
  })
}

// Caller groups daily and hourly updates in a transaction. Refreshes may replace the observation while a forecast is reviewed.
export function applyForecast(db: DatabaseSync, input: ForecastInput, estimate = input.baseline, now = new Date()): boolean {
  if (input.statDate !== calendarDate(0, now) || !Number.isSafeInteger(estimate)
      || estimate < input.minEstimate || estimate > input.maxEstimate) return false
  if (!hasTapDbTable(db, 'daily') || !hasTapDbTable(db, 'hourly')) return false
  const { changes } = db.prepare(`
    UPDATE tapdb_account_daily AS d SET estimated_dau = ?
    WHERE d.game_id = ? AND d.app_id = ? AND d.stat_date = ? AND d.is_final = 0
      AND d.dau = ? AND d.sampled_at = ? AND d.sampled_at <= ? AND ${currentTapDbApp('d')}
      AND EXISTS (
        SELECT 1 FROM tapdb_account_hourly h WHERE h.game_id = d.game_id AND h.app_id = d.app_id
          AND h.stat_date = d.stat_date AND h.sampled_at = d.sampled_at AND h.dau = d.dau
      )
  `).run(estimate, input.gameId, input.appId, input.statDate, input.dau, input.sampledAt, now.toISOString())
  if (!changes) return false
  db.prepare(`
    UPDATE tapdb_account_hourly SET estimated_dau = ?
    WHERE game_id = ? AND app_id = ? AND hour_start = ? AND stat_date = ? AND sampled_at = ? AND dau = ?
  `).run(estimate, input.gameId, input.appId, input.sampledAt.slice(0, 13) + ':00:00.000Z', input.statDate, input.sampledAt, input.dau)
  return true
}
