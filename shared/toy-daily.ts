import { toyMetricKeys } from './model.js'
import type { ToyDay, ToyMetricKey, ToyMetrics } from './model.js'

type Sample = { sampled_at: string; extra_metrics_json: string | null }

const oneHour = 3_600_000
const oneDay = 24 * oneHour
const rawKeys = {
  toy_daily_plays: 'toy_total_plays',
  toy_daily_likes: 'toy_total_likes',
  toy_daily_favorites: 'toy_total_favorites',
  toy_daily_comments: 'toy_total_comments',
  toy_daily_shares: 'toy_total_shares',
}

function values(sample: Sample): Partial<Record<ToyMetricKey, number>> {
  let raw: Record<string, unknown> | null = null
  try { raw = JSON.parse(sample.extra_metrics_json ?? 'null') } catch { /* A malformed sample has no usable counts. */ }
  return Object.fromEntries(toyMetricKeys.flatMap(key => {
    const value = raw?.[rawKeys[key]]
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? [[key, value]] : []
  }))
}

function mappedMetrics(getValue: (key: ToyMetricKey) => number | null): ToyMetrics {
  return Object.fromEntries(toyMetricKeys.map(key => [key, getValue(key)])) as ToyMetrics
}

export function toyDailyPoints(date: string, samples: Sample[]): ToyDay[] {
  const midnight = Date.parse(date + 'T00:00:00+08:00')
  const records = samples.map(sample => ({ sample, time: Date.parse(sample.sampled_at) }))
    .filter(({ time }) => time >= midnight && time < midnight + oneDay)
    .sort((a, b) => a.time - b.time)
  const first = records[0]
  const baseline = first && first.time < midnight + oneHour ? first : undefined
  const initial = baseline ? values(baseline.sample) : {}
  return records.map(({ sample, time }) => {
    const current = values(sample)
    return {
      sampled_at: sample.sampled_at,
      baseline_at: baseline?.sample.sampled_at ?? null,
      metrics: mappedMetrics(key => {
        const end = current[key]
        const start = initial[key]
        return baseline && time > baseline.time && end !== undefined && start !== undefined && end >= start ? end - start : null
      }),
    }
  })
}

export function summarizeToyDay(date: string, samples: Sample[]): ToyDay {
  return toyDailyPoints(date, samples).at(-1) ?? { metrics: mappedMetrics(() => null), baseline_at: null, sampled_at: null }
}

export function sumToyDays(days: ToyDay[]): ToyMetrics {
  return mappedMetrics(key => {
    const valid = days.flatMap(day => day.metrics[key] ?? [])
    return valid.length ? valid.reduce((sum, value) => sum + value, 0) : null
  })
}
