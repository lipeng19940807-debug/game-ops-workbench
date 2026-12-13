import type { DatabaseSync } from 'node:sqlite'
import type {
  AnalyticsOverview, AnalyticsPeriod, AnalyticsRange, CounterPoint, GameAnalytics, GameAnalyticsRange, KpiEvaluation, KpiStatus, MetricSummary,
  PlatformAnalytics, PlatformAnalyticsRange, PlatformAssessment, PlatformMetrics, PlaygamaMetrics,
  ReleaseMarker, Reminder, Rule, TapActiveExposureView, TapMiniConversionSample, TapPositionReading, ToyDay, TrendSeries,
} from '../shared/model.js'
import { arkDailyKeys, arkMoneyKeys, metricKeys, playgamaMetricKeys, tapTapMetricKeys } from '../shared/model.js'
import { douyinCardMetricKeys, douyinCardPlatform, douyinCardTotals } from '../shared/douyin-interest-card.js'
import { counterKeys, createDailyCounters, isCounterPlatform } from './daily-counters.js'
import { sumToyDays, summarizeToyDay, toyDailyPoints } from '../shared/toy-daily.js'
import { calendarDate } from './db.js'
import { reportedDailyMetrics, reportedHourlyMetrics } from './tapdb-dau.js'
import { compareTapPosition, createTapPositionReader, groupTapPositionView, isCompleteTapPosition, isTapPositionApp } from './tap-position.js'
import { legacyTapPositionView, projectTapPosition } from './tap-position-projection.js'
import { createTapMiniConversionReader } from './tap-mini-conversion.js'
import { createTapActiveExposureReader, summarizeActiveExposure } from './tap-active-exposure.js'

type Snapshot = MetricSummary & {
  game_id: string
  platform_id: string
  stat_date: string
  is_final: number
  extra_metrics_json: string | null
  currency: string
  dau_is_final?: number | null
  tap_position?: TapPositionReading
  legacy_position?: { impressions: number | null; click_rate: number | null }
}

type HourSample = Omit<Snapshot, 'is_final' | 'revenue' | 'revenue_cny' | 'currency'> & {
  hour_start: string
  sampled_at: string
  dau_sampled_at?: string | null
}
type ToySample = Pick<HourSample, 'game_id' | 'stat_date' | 'sampled_at' | 'extra_metrics_json'>

interface Placement {
  game_id: string
  game_name: string
  platform_id: string
  platform_name: string
  currency: string
  current_version: string | null
  live_version: string | null
  review_status: string
  platform_app_id: string | null
}

function windowFor<Range extends PlatformAnalyticsRange>(range: Range, today: string): AnalyticsPeriod<Range> {
  const duration = range === '7d' ? 7 : range === '30d' ? 30 : 1
  const offset = range === 'day-before-yesterday' ? 2 : range === 'yesterday' ? 1 : 0
  const end = Date.parse(today + 'T00:00:00Z') - offset * 86_400_000
  const dates = Array.from({ length: duration }, (_, index) =>
    new Date(end - (duration - 1 - index) * 86_400_000).toISOString().slice(0, 10))
  return { range, start_date: dates[0], end_date: dates[dates.length - 1], dates }
}

function collect<T>(items: T[], keyFor: (item: T) => string) {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const key = keyFor(item)
    const group = groups.get(key)
    if (group) group.push(item)
    else groups.set(key, [item])
  }
  return groups
}

const pairKey = (row: { game_id: string; platform_id: string }) => JSON.stringify([row.game_id, row.platform_id])
const totals = new Set(['impressions', 'dau', 'estimated_dau', 'revenue', 'revenue_cny'])
const storedTapTapMetricKeys = tapTapMetricKeys.filter(key => key !== 'active_exposure_rate')

function positionExtras(position?: TapPositionReading) {
  return { impressions: position?.impressions ?? null, click_rate: position?.ctr ?? null, position_clicks: position?.clicks ?? null,
    ...(position && { tap_position_coverage: position.coverage, tap_position_complete: isCompleteTapPosition(position),
      position_sampled_at: position.sampled_at }) }
}

function miniConversionExtras(conversion?: TapMiniConversionSample) {
  return { mini_app_start_rate: conversion?.rate ?? null,
    ...(conversion && { mini_conversion_sampled_at: conversion.sampled_at }) }
}

function emptyPositionRow(position: TapPositionReading): Snapshot {
  return { ...summarize([], position.stat_date), game_id: position.game_id, platform_id: 'taptap',
    stat_date: position.stat_date, is_final: Number(position.is_final), currency: 'CNY', tap_position: position,
    impressions: position.impressions,
    extra_metrics_json: JSON.stringify({ click_rate: position.ctr, position_clicks: position.clicks }) }
}

function summarize(rows: Snapshot[], today: string): MetricSummary {
  return Object.fromEntries([...metricKeys, 'revenue_cny' as const].map(key => {
    const values = rows
      .filter(row => key !== 'estimated_dau' || (row.stat_date === today && row.is_final === 0))
      .flatMap(row => row[key] ?? [])
    if (!values.length) return [key, null]
    const sum = values.reduce((total, value) => total + value, 0)
    return [key, totals.has(key) ? sum : sum / values.length]
  })) as MetricSummary
}

function extraReadings(row: Snapshot): Record<string, unknown> {
  if (row.extra_metrics_json) {
    try {
      const parsed: unknown = JSON.parse(row.extra_metrics_json)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
    } catch {
      // Historical snapshots can contain malformed extension data.
    }
  }
  return {}
}

function latestExtraMetrics<Key extends string>(rows: Snapshot[], keys: readonly Key[]): Record<Key, number | null> {
  const samples = rows.map(extraReadings)
  return Object.fromEntries(keys.map(key => {
    const latest = samples.findLast(sample => {
      const value = sample[key]
      return typeof value === 'number' && Number.isFinite(value) && value >= 0
    })
    return [key, latest?.[key] ?? null]
  })) as Record<Key, number | null>
}

function summarizePlaygama(rows: Snapshot[]): PlaygamaMetrics {
  const samples = rows.map(extraReadings)
  return Object.fromEntries(playgamaMetricKeys.map(key => {
    const counts = samples.flatMap(sample => {
      const value = sample[key]
      return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? [value] : []
    })
    return [key, counts.length ? counts.reduce((total, value) => total + value, 0) : null]
  })) as PlaygamaMetrics
}

function summarizePlatform(rows: Snapshot[], today: string, platformId?: string, days = 1): PlatformMetrics {
  const metrics: PlatformMetrics = summarize(rows, today)
  if (platformId === 'playgama-sandbox') return { ...metrics, ...summarizePlaygama(rows) }
  if (platformId === douyinCardPlatform) {
    const samples = rows.map(extraReadings)
    for (const key of douyinCardMetricKeys) {
      if (days > 1 && !douyinCardTotals.includes(key)) continue
      const values = samples.map(sample => sample[key]).filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
      metrics[key] = values.length ? values.reduce((sum, value) => sum + value, 0) : null
    }
  }
  if (platformId === '233') {
    const extras = rows.map(extraReadings)
    for (const key of arkMoneyKeys) {
      const values = extras.map(row => row[key]).filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
      metrics[key] = values.length ? values.reduce((a, b) => a + b, 0) : null
    }
    for (const key of arkDailyKeys) {
      const value = extras.length === 1 ? extras[0][key] : null
      metrics[key] = typeof value === 'number' && Number.isFinite(value) ? value : null
    }
  }
  return metrics
}

function readings(row: Snapshot, today: string) {
  return {
    ...extraReadings(row),
    ...Object.fromEntries(metricKeys.map(key => [key, row[key]])),
    revenue_cny: row.revenue_cny,
    estimated_dau: row.stat_date === today && row.is_final === 0 ? row.estimated_dau : null,
  } as Record<string, unknown>
}

export function evaluateRule(rule: Rule, current: number | null, date: string | null = null): KpiEvaluation {
  const target = rule.target_value
  const lowerIsBetter = rule.operator === '<=' || rule.operator === '<'
  let status: KpiStatus | null = null
  let progress: number | null = null
  if (current !== null) {
    const passes = rule.operator === '>=' ? current >= target : rule.operator === '>' ? current > target
      : rule.operator === '<=' ? current <= target : current < target
    const warning = rule.warning_value
    status = passes ? 'pass' : warning !== null && (lowerIsBetter ? current <= warning : current >= warning) ? 'warning' : 'fail'
    if (passes) progress = 100
    else {
      const distance = Math.abs(current - target)
      const basis = Math.max(Math.abs(target), Math.abs(current), Number.MIN_VALUE)
      progress = Math.max(0, Math.round(100 * (1 - distance / basis)))
    }
  }
  return { ...rule, current_value: current, status, progress_percent: progress, stat_date: date }
}

function displayCurrency(rows: Snapshot[], fallback: string) {
  const currencies = new Set(rows.filter(row => row.revenue !== null).map(row => row.currency))
  return { currency: currencies.size > 1 ? 'CNY' : [...currencies][0] ?? fallback, mixed: currencies.size > 1 }
}

function assess(placement: Placement, rules: Rule[], rows: Snapshot[], today: string): PlatformAssessment {
  const samples = rows.map(row => ({ date: row.stat_date, values: readings(row, today) }))
  const evaluations = rules.map(rule => {
    const sample = samples.findLast(({ values }) =>
      typeof values[rule.metric_key] === 'number' && Number.isFinite(values[rule.metric_key]))
    return evaluateRule(rule, sample ? sample.values[rule.metric_key] as number : null, sample?.date ?? null)
  })
  const kpi_summary = { pass: 0, warning: 0, fail: 0, unavailable: 0 }
  for (const result of evaluations) kpi_summary[result.status ?? 'unavailable']++
  return {
    platform_id: placement.platform_id, platform_name: placement.platform_name,
    currency: displayCurrency(rows, placement.currency).currency, rules: evaluations, kpi_summary,
  }
}

function trend(id: string, name: string, rows: Snapshot[], dates: string[], today: string, platformId?: string,
  toyDays?: Map<string, ToyDay>, counterDays?: CounterPoint[], conversions?: Map<string, TapMiniConversionSample>,
  activeExposure?: Map<string, TapActiveExposureView>): TrendSeries {
  const days = collect(rows, row => row.stat_date)
  return { id, name, points: dates.map((date, index) => {
    const daily = days.get(date) ?? []
    const counters = counterDays?.[index]
    return {
      date, is_partial: date === today && daily.some(row => row.is_final === 0),
      ...summarizePlatform(daily, today, platformId), ...toyDays?.get(date)?.metrics, ...counters?.metrics,
      ...(platformId === 'taptap' && daily[0]?.tap_position && positionExtras(daily[0].tap_position)),
      ...(platformId === 'taptap' && miniConversionExtras(conversions?.get(date))),
      ...(activeExposure && { active_exposure: activeExposure.get(date), active_exposure_rate: activeExposure.get(date)?.rate ?? null }),
      ...(counters?.sampled_at && { sampled_at: counters.sampled_at }),
    }
  }) }
}

function hourlyTrend(placement: Placement, hours: string[], samples: HourSample[], sampleHours = hours): TrendSeries {
  const byHour = new Map(samples.map(sample => [sample.hour_start, sample]))
  const { platform_id: id, platform_name: name, currency } = placement
  const toyPoints = id === 'bilibili-toy'
    ? new Map(toyDailyPoints(calendarDate(0, new Date(sampleHours[0])), samples).map(point => [point.sampled_at, point.metrics])) : undefined
  return { id, name, points: hours.map((date, index) => {
    const sample = byHour.get(sampleHours[index])
    const readings = sample ? [{ ...sample, is_final: 0, revenue: null, revenue_cny: null, currency }] : []
    return {
      date, is_partial: sample !== undefined,
      ...summarizePlatform(readings, sample?.stat_date ?? '', id),
      ...(sample && toyPoints?.get(sample.sampled_at)),
      ...(id === 'taptap' && latestExtraMetrics(readings, storedTapTapMetricKeys)),
      ...(sample && { sampled_at: sample.sampled_at, stat_date: sample.stat_date }),
      ...(sample?.dau_sampled_at && { dau_sampled_at: sample.dau_sampled_at }),
    }
  }) }
}

function compareVersions(left: string, right: string): number | null {
  const parse = (version: string) => /^v?(\d+(?:\.\d+)*)(?:-([\w.-]+))?(?:\+[\w.-]+)?$/i.exec(version.trim())
  const first = parse(left)
  const second = parse(right)
  if (!first || !second) return null
  const a = first[1].split('.').map(Number)
  const b = second[1].split('.').map(Number)
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const delta = (a[index] ?? 0) - (b[index] ?? 0)
    if (delta) return delta
  }
  if (!first[2] || !second[2]) return Number(!first[2]) - Number(!second[2])
  const x = first[2].split('.')
  const y = second[2].split('.')
  for (let index = 0; index < Math.min(x.length, y.length); index++) {
    if (x[index] === y[index]) continue
    const numericX = /^\d+$/.test(x[index])
    const numericY = /^\d+$/.test(y[index])
    if (numericX && numericY) return Number(x[index]) - Number(y[index])
    if (numericX !== numericY) return numericX ? -1 : 1
    return x[index] < y[index] ? -1 : 1
  }
  return x.length - y.length
}

const onSale = (row: Placement) => row.review_status === 'live' || Boolean(row.live_version)

export function createAnalytics(db: DatabaseSync, clock = () => new Date()) {
  const dailyMetrics = reportedDailyMetrics(db)
  const tapPosition = createTapPositionReader(db)
  const miniConversion = createTapMiniConversionReader(db)
  const tapActiveExposure = createTapActiveExposureReader(db)
  const readCounters = createDailyCounters(db)
  const placements = db.prepare(`
    SELECT gp.game_id, g.name AS game_name, gp.platform_id, p.name AS platform_name, p.currency,
      g.current_version, gp.live_version, gp.review_status, gp.platform_app_id
    FROM game_platforms gp JOIN games g ON g.id = gp.game_id
    JOIN platforms p ON p.id = gp.platform_id WHERE p.enabled = 1
    ORDER BY g.rowid, p.rowid
  `)
  const readRules = db.prepare('SELECT * FROM platform_kpi_rules ORDER BY rowid')
  const releasedDate = db.prepare(`
    SELECT released_date FROM game_versions
    WHERE game_id = ? AND version_code = ? AND status = 'released' AND released_date IS NOT NULL
  `)
  const readMetrics = db.prepare(`
    SELECT m.*, COALESCE(m.currency, p.currency) AS metric_currency
    FROM ${dailyMetrics} m JOIN platforms p ON p.id = m.platform_id AND p.enabled = 1
    WHERE m.stat_date BETWEEN ? AND ? ORDER BY m.stat_date
  `)
  const hasHourly = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='hourly_metrics'").get()
  const readToyHours = hasHourly ? db.prepare(`
    SELECT game_id, stat_date, sampled_at, extra_metrics_json
    FROM hourly_metrics WHERE platform_id='bilibili-toy' AND stat_date BETWEEN ? AND ? AND sampled_at <= ?
      AND (? IS NULL OR game_id = ?)
  `) : null

  function toyHours(start: string, end: string, now: Date, gameId: string | null = null) {
    const rows = readToyHours?.all(start, end, now.toISOString(), gameId, gameId) as ToySample[] | undefined
    return collect(rows ?? [], row => row.game_id)
  }

  function toyDays(dates: string[], samples: ToySample[]) {
    const byDate = collect(samples, row => row.stat_date)
    return new Map(dates.map(date => [date, summarizeToyDay(date, byDate.get(date) ?? [])]))
  }

  function collectPeriod<Range extends PlatformAnalyticsRange>(range: Range, utc = false, now = clock(), completeDays = false) {
    const today = utc ? now.toISOString().slice(0, 10) : calendarDate(0, now)
    const period = windowFor(range, completeDays && (range === '7d' || range === '30d') ? calendarDate(-1, now) : today)
    const allPlacements = placements.all() as unknown as Placement[]
    const synthetic = new Set(allPlacements.filter(row => row.platform_id === 'taptap' && row.platform_app_id?.startsWith('demo-'))
      .map(row => row.game_id))
    const enabledTapGames = new Set(allPlacements.filter(row => row.platform_id === 'taptap').map(row => row.game_id))
    const positionRows = tapPosition.daily(period.start_date, period.end_date, now).filter(row => enabledTapGames.has(row.game_id))
    const conversions = new Map([...collect(miniConversion.daily(period.start_date, period.end_date, now)
      .filter(row => enabledTapGames.has(row.game_id)), row => row.game_id)]
      .map(([id, samples]) => [id, new Map(samples.map(row => [row.stat_date, row]))] as const))
    const rows = projectTapPosition(readMetrics.all(period.start_date, period.end_date).map(row => ({
      ...row, currency: row.metric_currency,
      ...(row.platform_id === 'taptap' && row.dau_is_final === 0 && String(row.stat_date) < calendarDate(0, now)
        && { dau: null, estimated_dau: null }),
    })) as unknown as Snapshot[], positionRows, synthetic, emptyPositionRow)
    const rowsByPair = collect(rows, pairKey)
    const rules = collect(readRules.all() as unknown as (Rule & { platform_id: string })[], rule => rule.platform_id)
    function assessment(placement: Placement) {
      return assess(placement, rules.get(placement.platform_id) ?? [], rowsByPair.get(pairKey(placement)) ?? [], today)
    }
    return { period, now, today, rows, rowsByPair, assessment, placements: allPlacements,
      positionRows, conversions, synthetic,
      activeExposure: tapActiveExposure(period.start_date, period.end_date, now, range === 'today') }
  }

  function positionContext(now: Date, range: PlatformAnalyticsRange, selected: string, gameId?: string) {
    if (range === 'today') {
      const before = calendarDate(-1, now)
      return { basis: 'same-hour' as const, previous: tapPosition.hours(before, before, now, gameId) }
    }
    if (range === 'yesterday' || range === 'day-before-yesterday') {
      const before = new Date(Date.parse(selected + 'T00:00:00Z') - 86_400_000).toISOString().slice(0, 10)
      return { basis: 'complete-days' as const, previous: tapPosition.daily(before, before, now, gameId) }
    }
    return { basis: undefined, previous: [] }
  }

  function positionSummary(data: ReturnType<typeof collectPeriod>, scope: Placement[],
    { basis, previous }: ReturnType<typeof positionContext>) {
    const games = new Set(scope.filter(row => row.platform_id === 'taptap' && isTapPositionApp(row.platform_app_id)).map(row => row.game_id))
    if (!games.size) return undefined
    const measured = data.positionRows.filter(row => games.has(row.game_id))
    const anchor = measured.flatMap(row => row.hour_start ?? []).sort().at(-1)
    const legacy = legacyTapPositionView(data.rows.filter(row => row.platform_id === 'taptap' && games.has(row.game_id)))
    return groupTapPositionView(measured, previous, games.size * data.period.dates.length, basis, anchor, legacy)
  }

  function activeExposureSummary(data: ReturnType<typeof collectPeriod>, scope: Placement[],
    context: ReturnType<typeof positionContext>) {
    const games = new Set(scope.filter(row => row.platform_id === 'taptap' && isTapPositionApp(row.platform_app_id)).map(row => row.game_id))
    if (!games.size) return undefined
    const measured = data.positionRows.filter(row => games.has(row.game_id))
    // For today's portfolio compare and sum one common hour, not each game's individually last observed hour.
    const anchor = data.period.range === 'today' ? measured.flatMap(row => row.hour_start ?? []).sort().at(-1) : undefined
    return data.activeExposure.view(measured, games.size * data.period.dates.length, { ...context, anchor })
  }

  function exposureByDate(data: ReturnType<typeof collectPeriod>, positions: TapPositionReading[]) {
    const byDate = collect(positions, row => row.stat_date)
    return new Map(data.period.dates.map(date => [date, data.activeExposure.view(byDate.get(date) ?? [], 1)]))
  }

  const anomalies = db.prepare(`
    WITH latest AS (
      SELECT m.game_id, m.platform_id, MAX(m.stat_date) AS stat_date FROM ${dailyMetrics} m
      JOIN platforms p ON p.id = m.platform_id AND p.enabled = 1
      WHERE m.is_final = 1 AND m.stat_date <= ?
      GROUP BY m.game_id, m.platform_id
    )
    SELECT m.game_id, m.platform_id, m.stat_date,
      CASE WHEN m.dau_is_final IS NOT 0 THEN m.dau END AS dau, m.revenue_cny,
      AVG(CASE WHEN previous.dau_is_final IS NOT 0 THEN previous.dau END) AS baseline_dau, AVG(previous.revenue_cny) AS baseline_revenue_cny
    FROM latest l JOIN ${dailyMetrics} m USING (game_id, platform_id, stat_date)
    JOIN ${dailyMetrics} previous ON previous.game_id = m.game_id AND previous.platform_id = m.platform_id
      AND previous.is_final = 1 AND previous.stat_date BETWEEN DATE(m.stat_date, '-7 days') AND DATE(m.stat_date, '-1 day')
    GROUP BY m.game_id, m.platform_id, m.stat_date
  `)

  function overview(range: AnalyticsRange): AnalyticsOverview {
    const data = collectPeriod(range)
    const positions = positionContext(data.now, range, data.period.start_date)
    const reminders: Reminder[] = []
    const differences = new Map(anomalies.all(data.period.end_date)
      .map(row => [pairKey(row as { game_id: string; platform_id: string }), row]))
    for (const placement of data.placements.filter(onSale)) {
      const { game_id, game_name, platform_id, platform_name, live_version, current_version } = placement
      const context = { game_id, game_name, platform_id, platform_name }
      for (const rule of data.assessment(placement).rules) {
        if (rule.status === 'warning' || rule.status === 'fail') reminders.push({ ...context, type: 'kpi', rule: { ...rule, status: rule.status } })
      }
      const difference = differences.get(pairKey(placement))
      if (difference) for (const metric of ['dau', 'revenue_cny'] as const) {
        const current = difference[metric]
        const baseline = difference['baseline_' + metric]
        if (typeof current !== 'number' || typeof baseline !== 'number' || baseline <= 0) continue
        const change = (current - baseline) / baseline
        if (Math.abs(change) > 0.25) reminders.push({
          ...context, type: 'anomaly', metric, date: difference.stat_date as string,
          current_value: current, baseline, change_percent: change * 100,
        })
      }
      if (live_version && current_version && live_version !== current_version) {
        const ordered = compareVersions(live_version, current_version)
        const before = ordered === null ? releasedDate.get(game_id, live_version)?.released_date : null
        const after = ordered === null ? releasedDate.get(game_id, current_version)?.released_date : null
        if ((ordered !== null && ordered < 0) || (typeof before === 'string' && typeof after === 'string' && before < after)) {
          reminders.push({ ...context, type: 'version', live_version, current_version })
        }
      }
    }
    const lastSync = db.prepare(`
      SELECT status, started_at, finished_at FROM sync_logs ORDER BY started_at DESC, rowid DESC LIMIT 1
    `).get() as AnalyticsOverview['last_sync'] | undefined
    return {
      ...data.period, metrics: { ...summarize(data.rows, data.today), revenue: null }, reminders, last_sync: lastSync ?? null,
      tap_position_summary: positionSummary(data, data.placements, positions),
      tap_active_exposure_summary: activeExposureSummary(data, data.placements, positions),
      open_task_count: Number(db.prepare("SELECT COUNT(*) AS count FROM tasks WHERE status <> 'done'").get()?.count),
    }
  }

  function byPlatform(platformId: string, range: PlatformAnalyticsRange): PlatformAnalytics {
    const playgama = platformId === 'playgama-sandbox'
    const data = collectPeriod(range, playgama, clock(), platformId === douyinCardPlatform)
    const counters = isCounterPlatform(platformId) ? readCounters(platformId, data.period.dates, data.now) : undefined
    const scoped = data.placements.filter(row => (platformId === 'all' || row.platform_id === platformId) &&
      (platformId !== 'bilibili-video' || counters?.has(row.game_id)))
    const preceding = calendarDate(-1, data.now)
    const positions = platformId === 'taptap' || platformId === 'all'
      ? positionContext(data.now, range, data.period.start_date) : undefined
    const positionsByGame = collect(data.positionRows, row => row.game_id)
    const toySamples = platformId === 'bilibili-toy'
      ? toyHours(range === 'today' ? preceding : data.period.start_date, data.period.end_date, data.now) : undefined
    const ranked = Array.from(collect(scoped, row => row.game_id).values(), group => {
      const rows = group.flatMap(placement => data.rowsByPair.get(pairKey(placement)) ?? [])
      const { game_id, game_name } = group[0]
      const counter = counters?.get(game_id)
      const gameSamples = toySamples?.get(game_id) ?? []
      const measured = toySamples && toyDays(data.period.dates, gameSamples)
      const toyToday = range === 'today' ? measured?.get(data.today) : undefined
      const sameHour = toyToday?.sampled_at ? new Date(Date.parse(toyToday.sampled_at) - 86_400_000).toISOString().slice(0, 13) : null
      const yesterday = sameHour ? toyDailyPoints(preceding, gameSamples).findLast(point => point.sampled_at?.slice(0, 13) === sameHour) : undefined
      const days = measured && [...measured.values()]
      const metrics = { ...summarizePlatform(rows, data.today, platformId, data.period.dates.length), ...(days && sumToyDays(days)), ...counter?.metrics }
      const taptap = group.some(row => row.platform_id === 'taptap' && isTapPositionApp(row.platform_app_id))
      const position = positions && taptap ? groupTapPositionView(positionsByGame.get(game_id) ?? [], positions.previous,
        data.period.dates.length, positions.basis, undefined, legacyTapPositionView(rows)) : undefined
      const activeExposure = positions && taptap ? data.activeExposure.view(positionsByGame.get(game_id) ?? [], data.period.dates.length, positions) : undefined
      const conversion = taptap && platformId === 'taptap' && data.period.dates.length === 1
        ? data.conversions.get(game_id)?.get(data.period.start_date) : undefined
      if (platformId === 'taptap' && position) {
        metrics.impressions = position.impressions
        metrics.position_clicks = position.clicks
        metrics.click_rate = position.ctr
      }
      if (platformId === 'taptap') metrics.mini_app_start_rate = conversion?.rate ?? null
      if (activeExposure) metrics.active_exposure_rate = activeExposure.rate
      if (displayCurrency(rows, group[0].currency).mixed) metrics.revenue = platformId === 'all' ? null : metrics.revenue_cny
      return { game_id, game_name, metrics, assessments: group.map(data.assessment),
        ...(days && { toy_days: days.filter(day => day.metrics.toy_daily_plays !== null).length }),
        ...(toyToday && { toy_today: toyToday }), ...(yesterday && { toy_yesterday_same_hour: yesterday }),
        ...(counter && { counter: counter.counter }),
        ...(position && { tap_position: position }),
        ...(conversion && { mini_conversion: conversion }),
        ...(activeExposure && { active_exposure: activeExposure }),
        trend: trend(game_id, game_name, rows, data.period.dates, data.today, platformId, measured, counter?.dayPoints,
          platformId === 'taptap' ? data.conversions.get(game_id) : undefined,
          activeExposure ? exposureByDate(data, positionsByGame.get(game_id) ?? []) : undefined) }
    })
    const sortKey = playgama ? 'sandbox_30s_sessions_utc' : isCounterPlatform(platformId) ? counterKeys[platformId][0]
      : platformId === 'bilibili-toy' ? 'toy_daily_plays' : platformId === douyinCardPlatform ? 'douyin_show_cnt' : 'dau'
    ranked.sort((a, b) => (b.metrics[sortKey] ?? -1) - (a.metrics[sortKey] ?? -1) || a.game_name.localeCompare(b.game_name, 'zh-CN'))
    const videos = platformId === 'bilibili-video' ? [...(counters?.values() ?? [])].flatMap(result => result.videos) : undefined
    return { ...data.period, ...(videos && {videos}),
      ...(positions && { tap_position_summary: positionSummary(data, scoped, positions) }),
      ...(positions && { tap_active_exposure_summary: activeExposureSummary(data, scoped, positions) }),
      games: ranked.map(({ trend: _trend, ...game }) => game), trends: ranked.map(game => game.trend) }
  }

  function byGame(gameId: string, range: GameAnalyticsRange): GameAnalytics {
    const data = collectPeriod(range)
    const scoped = data.placements.filter(row => row.game_id === gameId && onSale(row))
    const utcToday = data.now.toISOString().slice(0, 10)
    const utcData = range === 'today' && utcToday !== data.today && scoped.some(row => row.platform_id === 'playgama-sandbox')
      ? collectPeriod('today', true, data.now) : data
    const start = Date.parse(data.today + 'T00:00:00+08:00')
    const hours = range === 'today' ? Array.from({ length: 24 }, (_, hour) => new Date(start + hour * 3_600_000).toISOString()) : null
    const yesterdayHours = hours?.map(hour => new Date(Date.parse(hour) - 86_400_000).toISOString())
    // Older databases opened read-only may not have run the hourly schema migration yet.
    const hourlyRows = hours && yesterdayHours && hasHourly
      ? (db.prepare(`SELECT * FROM ${reportedHourlyMetrics(db)} WHERE game_id = ? AND hour_start BETWEEN ? AND ?
          AND (sampled_at <= ? OR dau_sampled_at <= ?)`)
        .all(gameId, yesterdayHours[0], hours[23], data.now.toISOString(), data.now.toISOString()) as unknown as HourSample[])
        .map(row => {
          const now = data.now.toISOString()
          const clean = row.sampled_at > now ? { ...row, impressions: null, d1_retention: null, rating: null,
            avg_playtime_sec: null, extra_metrics_json: null, sampled_at: row.dau_sampled_at! } : row
          return clean.dau_sampled_at && clean.dau_sampled_at > now
            ? { ...clean, dau: null, estimated_dau: null, dau_sampled_at: null } : clean
        })
      : []
    const byPlatformHour = collect(hourlyRows, row => row.platform_id)
    const positionHours = hours && scoped.some(row => row.platform_id === 'taptap' && isTapPositionApp(row.platform_app_id))
      ? new Map(tapPosition.hours(calendarDate(-1, data.now), data.today, data.now, gameId).map(row => [row.hour_start, row]))
      : undefined
    const conversionHours = positionHours && new Map(miniConversion.hours(data.today, data.today, data.now, gameId)
      .map(row => [row.hour_start, row]))
    const positionTimeContext = positionContext(data.now, range, data.period.start_date, gameId)
    const currentPositions = data.positionRows.filter(row => row.game_id === gameId)
    const toySamples = scoped.some(row => row.platform_id === 'bilibili-toy')
      ? hours ? byPlatformHour.get('bilibili-toy') ?? [] : toyHours(data.period.start_date, data.period.end_date, data.now, gameId).get(gameId) ?? []
      : undefined
    const measured = toySamples && toyDays(data.period.dates, toySamples)
    const counterData = new Map(scoped.flatMap(row => isCounterPlatform(row.platform_id)
      ? [[row.platform_id, readCounters(row.platform_id, data.period.dates, data.now, gameId).get(gameId)] as const] : []))
    function gameHourTrend(row: Placement, side: 'today' | 'current' | 'previous'): TrendSeries {
      const entry = isCounterPlatform(row.platform_id) ? counterData.get(row.platform_id) : undefined
      if (!entry || !isCounterPlatform(row.platform_id)) {
        const original = hourlyTrend(row, hours!, byPlatformHour.get(row.platform_id) ?? [], side === 'previous' ? yesterdayHours! : hours!)
        if (row.platform_id !== 'taptap' || data.synthetic.has(gameId)) return original
        return { ...original, points: original.points.map((point, i) => {
          const current = positionHours?.get(hours![i])
          const previous = positionHours?.get(yesterdayHours![i])
          const comparable = current && previous && compareTapPosition(current, previous)
          const position = side === 'today' ? current : comparable ? side === 'current' ? current : previous : undefined
          const conversion = side === 'today' ? conversionHours?.get(hours![i]) : undefined
          const liveRate = data.activeExposure.read(current, 'hour')
          const previousRate = comparable ? data.activeExposure.read(previous, 'hour') : undefined
          const exposure = side === 'today' ? liveRate : liveRate && previousRate ? side === 'current' ? liveRate : previousRate : undefined
          const view = summarizeActiveExposure(exposure ? [exposure] : [], 1)
          return { ...point, ...positionExtras(position), ...miniConversionExtras(conversion),
            active_exposure_rate: view.rate, active_exposure: view,
            ...(position && { sampled_at: point.sampled_at ?? position.sampled_at, stat_date: position.stat_date,
              is_partial: side !== 'previous' || point.is_partial }) }
        }) }
      }
      return { id: row.platform_id, name: row.platform_name, points: hours!.map(date => {
        const result = side === 'today' ? entry.atHour(data.today, date) : entry.compareHour(data.today, date)[side]
        return { date, is_partial: side !== 'previous' && Boolean(result.sampled_at), ...summarize([], data.today), ...result.metrics,
          ...(result.sampled_at && { sampled_at: result.sampled_at }) }
      }) }
    }
    const release_markers = hours ? [] : db.prepare(`
      SELECT version_code, title, released_date FROM game_versions
      WHERE game_id = ? AND status = 'released' AND released_date BETWEEN ? AND ? ORDER BY released_date, rowid
    `).all(gameId, data.period.start_date, data.period.end_date) as unknown as ReleaseMarker[]
    return {
      ...data.period, release_markers,
      ...(hours && yesterdayHours && {
        trend_hours: hours,
        yesterday_hourly_trends: scoped.map(row => gameHourTrend(row, 'previous')),
        paired_today_hourly_trends: scoped.filter(row => row.platform_id === 'bilibili-video' || row.platform_id === 'taptap' &&
          isTapPositionApp(row.platform_app_id)).map(row => gameHourTrend(row, 'current')),
      }),
      platforms: scoped.map(row => {
        const platformData = row.platform_id === 'playgama-sandbox' ? utcData : data
        const rows = platformData.rowsByPair.get(pairKey(row)) ?? []
        const counter = isCounterPlatform(row.platform_id) ? counterData.get(row.platform_id) : undefined
        const metrics: PlatformMetrics = range === 'today' || row.platform_id === 'bilibili-toy' || row.platform_id === douyinCardPlatform || counter ? {
          ...summarizePlatform(rows, platformData.today, row.platform_id, data.period.dates.length),
          ...(row.platform_id === 'taptap' && latestExtraMetrics(rows, storedTapTapMetricKeys)),
          ...(row.platform_id === 'bilibili-toy' && measured && sumToyDays([...measured.values()])),
          ...counter?.metrics,
        } : summarize(rows, data.today)
        const position = row.platform_id === 'taptap' && isTapPositionApp(row.platform_app_id)
          ? groupTapPositionView(currentPositions, positionTimeContext.previous, data.period.dates.length,
            positionTimeContext.basis, undefined, legacyTapPositionView(rows)) : undefined
        const activeExposure = position ? data.activeExposure.view(currentPositions, data.period.dates.length, positionTimeContext) : undefined
        const conversion = row.platform_id === 'taptap' && platformData.period.dates.length === 1
          ? platformData.conversions.get(gameId)?.get(platformData.period.start_date) : undefined
        if (position) {
          metrics.impressions = position.impressions
          metrics.position_clicks = position.clicks
          metrics.click_rate = position.ctr
        }
        if (row.platform_id === 'taptap') metrics.mini_app_start_rate = conversion?.rate ?? null
        if (activeExposure) metrics.active_exposure_rate = activeExposure.rate
        if (displayCurrency(rows, row.currency).mixed) metrics.revenue = metrics.revenue_cny
        return { ...platformData.assessment(row), live_version: row.live_version, metrics,
          ...(counter && { counter: counter.counter }),
          ...(position && { tap_position: position }),
          ...(conversion && { mini_conversion: conversion }),
          ...(activeExposure && { active_exposure: activeExposure }),
          ...(row.platform_id === 'bilibili-toy' && measured && {
            toy_days: [...measured.values()].filter(day => day.metrics.toy_daily_plays !== null).length,
            ...(hours && { toy_today: measured.get(data.today) }),
          }),
          ...(range === 'today' && row.platform_id === 'playgama-sandbox' && { stat_date: platformData.today }) }
      }),
      trends: scoped.map(row => hours ? gameHourTrend(row, 'today')
        : trend(row.platform_id, row.platform_name, data.rowsByPair.get(pairKey(row)) ?? [], data.period.dates, data.today,
          row.platform_id === 'bilibili-toy' || row.platform_id === 'taptap' || row.platform_id === douyinCardPlatform ? row.platform_id : undefined,
          row.platform_id === 'bilibili-toy' ? measured : undefined,
          isCounterPlatform(row.platform_id) ? counterData.get(row.platform_id)?.dayPoints : undefined,
          row.platform_id === 'taptap' ? data.conversions.get(gameId) : undefined,
          row.platform_id === 'taptap' && isTapPositionApp(row.platform_app_id) ? exposureByDate(data, currentPositions) : undefined)),
    }
  }

  return { overview, byPlatform, byGame }
}
