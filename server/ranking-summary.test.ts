import assert from 'node:assert/strict'
import { test } from 'node:test'
import { itchMetricKeys, playgamaMetricKeys, toyMetricKeys, videoMetricKeys } from '../shared/model.js'
import type { PlatformMetrics } from '../shared/model.js'
import { summarizeRankingMetric } from '../shared/ranking-summary.js'

type Row = Partial<PlatformMetrics>
const valueOf = (row: Row, field: keyof PlatformMetrics) => row[field]

test('合计区别缺数与实测零，跳过无效读数并统计覆盖数', () => {
  const missing: Row[] = [{ dau: null }, {}, { dau: NaN }, { dau: Infinity }]
  assert.deepEqual(summarizeRankingMetric(missing, 'dau', valueOf), { total: null, reported: 0 })
  assert.deepEqual(summarizeRankingMetric([], 'dau', valueOf), { total: null, reported: 0 })
  assert.deepEqual(summarizeRankingMetric([...missing, { dau: 0 }], 'dau', valueOf), { total: 0, reported: 1 })
  assert.deepEqual(summarizeRankingMetric([...missing, { dau: 0 }, { dau: 15 }], 'dau', valueOf), { total: 15, reported: 2 })
})

test('合计接受平台有效净减，游戏排序不改变数值或覆盖', () => {
  const rows: Row[] = [{ video_daily_likes: -4 }, { video_daily_likes: 1 }, {}, { video_daily_likes: 0 }]
  const expected = { total: -3, reported: 3 }
  assert.deepEqual(summarizeRankingMetric(rows, 'video_daily_likes', valueOf), expected)
  assert.deepEqual(summarizeRankingMetric(rows.toReversed(), 'video_daily_likes', valueOf), expected)
  const platformFields = [...playgamaMetricKeys, ...itchMetricKeys, ...toyMetricKeys, ...videoMetricKeys]
  for (const key of platformFields) {
    assert.deepEqual(summarizeRankingMetric([{ [key]: 2 }], key, valueOf), { total: 2, reported: 1 })
  }
})

test('收益可使用人民币折算字段，留存率、点击率、评分和平均时长不加总', () => {
  const rows: Row[] = [{ revenue: 2.5, revenue_cny: 18 }, { revenue: 12, revenue_cny: null }, { revenue: 17.25, revenue_cny: 17.25 }]
  assert.deepEqual(summarizeRankingMetric(rows, 'revenue_cny', valueOf), { total: 35.25, reported: 2 })
  for (const field of ['d1_retention', 'click_rate', 'rating', 'avg_playtime_sec'] as const) {
    assert.equal(summarizeRankingMetric([{ [field]: 7 }], field, valueOf), null)
  }
})
