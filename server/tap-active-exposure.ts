import type { DatabaseSync } from 'node:sqlite'
import type { TapActiveExposurePair, TapActiveExposureView, TapPositionReading } from '../shared/model.js'
import { calendarDate } from './db.js'
import { compareTapPosition, isCompleteTapPosition } from './tap-position.js'
import { currentTapDbApp, hasTapDbTable } from './tapdb-dau.js'

type AccountReading = Pick<TapPositionReading, 'game_id' | 'app_id' | 'stat_date' | 'sampled_at'> & { dau: number }
type DailyAccount = AccountReading & { is_final: number }
type HourlyAccount = AccountReading & { hour_start: string }
type MatchedReading = { position: TapPositionReading; active: number; impressions: number; sampled_at: string }

const validCount = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0
const bindingKey = (row: Pick<TapPositionReading, 'game_id' | 'app_id' | 'stat_date'>) =>
  JSON.stringify([row.game_id, row.app_id, row.stat_date])
const hourlyKey = (row: Pick<TapPositionReading, 'game_id' | 'app_id' | 'stat_date' | 'hour_start'>) =>
  JSON.stringify([row.game_id, row.app_id, row.stat_date, row.hour_start])

function atHour(row: { hour_start: string | null; sampled_at: string; stat_date: string }) {
  const time = new Date(row.sampled_at)
  return Number.isFinite(time.getTime()) && calendarDate(0, time) === row.stat_date &&
    row.hour_start === time.toISOString().slice(0, 13) + ':00:00.000Z'
}

export function summarizeActiveExposure(readings: MatchedReading[], expected: number): TapActiveExposurePair {
  if (!readings.length) return { active: null, impressions: null, rate: null, matched: 0, expected, sampled_at: null }
  const active = readings.reduce((sum, row) => sum + row.active, 0)
  const impressions = readings.reduce((sum, row) => sum + row.impressions, 0)
  return { active, impressions, rate: active / impressions * 100, matched: readings.length, expected,
    sampled_at: readings.reduce((latest, row) => row.sampled_at > latest ? row.sampled_at : latest, '') }
}

export function createTapActiveExposureReader(db: DatabaseSync) {
  // The isolated account tables hold only verified TapDB account totals. The old device / dashboard counts are never paired.
  const daily = hasTapDbTable(db, 'daily') ? db.prepare(`SELECT a.game_id, a.app_id, a.stat_date, a.sampled_at, a.dau, a.is_final
    FROM tapdb_account_daily a WHERE a.stat_date BETWEEN ? AND ? AND a.sampled_at <= ? AND a.is_final=1 AND ${currentTapDbApp('a')}`) : undefined
  const hourly = hasTapDbTable(db, 'hourly') ? db.prepare(`SELECT a.game_id, a.app_id, a.stat_date, a.sampled_at, a.dau, a.hour_start
    FROM tapdb_account_hourly a WHERE a.stat_date BETWEEN ? AND ? AND a.sampled_at <= ? AND ${currentTapDbApp('a')}`) : undefined
  return (start: string, end: string, now: Date, includePreviousHour: boolean) => {
    const today = calendarDate(0, now)
    const yesterday = calendarDate(-1, now)
    const earlier = new Date(Date.parse(start + 'T00:00:00Z') - 86_400_000).toISOString().slice(0, 10)
    const days = new Map(((daily?.all(earlier, end, now.toISOString()) ?? []) as unknown as DailyAccount[])
      .map(row => [bindingKey(row), row]))
    const hours = new Map((end !== today ? [] : ((hourly?.all(includePreviousHour ? yesterday : today, today, now.toISOString()) ?? []) as unknown as HourlyAccount[]))
      .map(row => [hourlyKey(row), row]))

    function read(position: TapPositionReading | undefined, kind?: 'hour' | 'day'): MatchedReading | undefined {
      if (!position || !isCompleteTapPosition(position) || !validCount(position.impressions) || position.impressions === 0) return
      const hourlySample = kind === 'hour' || (kind === undefined && position.stat_date === today)
      const account = hourlySample ? hours.get(hourlyKey(position)) : position.is_final && position.stat_date < today
        ? days.get(bindingKey(position)) : undefined
      if (!account || !validCount(account.dau) || (hourlySample && (!atHour(position) || !('hour_start' in account) || !atHour(account)))) return
      return { position, active: account.dau, impressions: position.impressions,
        sampled_at: position.sampled_at > account.sampled_at ? position.sampled_at : account.sampled_at }
    }

    function view(positions: TapPositionReading[], expected: number, options?: {
      basis?: 'same-hour' | 'complete-days'
      previous: TapPositionReading[]
      anchor?: string
    }): TapActiveExposureView {
      const samples = positions.filter(position => !options?.anchor || position.hour_start === options.anchor)
        .flatMap(position => read(position) ?? [])
      const overall = summarizeActiveExposure(samples, expected)
      const basis = options?.basis
      if (!basis || !samples.length) return overall
      const previous = new Map(options.previous.map(position => [
        basis === 'same-hour' ? hourlyKey(position) : bindingKey(position), position,
      ]))
      const pairs = samples.flatMap(current => {
        const position = current.position
        const prior = (date: string) => new Date(Date.parse(date) - 86_400_000).toISOString()
        const stat_date = prior(position.stat_date).slice(0, 10)
        const previousPosition = basis === 'same-hour' && position.hour_start
          ? previous.get(hourlyKey({ ...position, stat_date, hour_start: prior(position.hour_start) }))
          : basis === 'complete-days' ? previous.get(bindingKey({ ...position, stat_date })) : undefined
        if (!previousPosition || !compareTapPosition(position, previousPosition, basis)) return []
        const priorSample = read(previousPosition, basis === 'same-hour' ? 'hour' : 'day')
        return priorSample ? [{ current, previous: priorSample }] : []
      })
      return pairs.length ? { ...overall, comparison: { basis,
        current: summarizeActiveExposure(pairs.map(row => row.current), expected),
        previous: summarizeActiveExposure(pairs.map(row => row.previous), expected),
      } } : overall
    }

    return { read, view }
  }
}
