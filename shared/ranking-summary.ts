import { arkMoneyKeys, itchMetricKeys, playgamaMetricKeys, toyMetricKeys, videoMetricKeys } from './model.js'
import { douyinCardTotals } from './douyin-interest-card.js'
import type { PlatformMetrics } from './model.js'

type RankingField = keyof PlatformMetrics
const additive = new Set<RankingField>([
  'impressions', 'dau', 'estimated_dau', 'revenue', 'revenue_cny',
  ...douyinCardTotals, ...playgamaMetricKeys, ...itchMetricKeys, ...toyMetricKeys, ...videoMetricKeys, ...arkMoneyKeys,
])

export function summarizeRankingMetric<Row>(
  rows: readonly Row[],
  field: RankingField,
  valueOf: (row: Row, field: RankingField) => number | null | undefined,
): { total: number | null; reported: number } | null {
  if (!additive.has(field)) return null
  let total = 0
  let reported = 0
  for (const row of rows) {
    const value = valueOf(row, field)
    if (typeof value !== 'number' || !Number.isFinite(value)) continue
    total += value
    reported++
  }
  return { total: reported ? total : null, reported }
}
