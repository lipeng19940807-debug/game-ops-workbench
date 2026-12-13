import assert from 'node:assert/strict'
import { test } from 'node:test'
import { douyinCardDailyValues } from './douyin-interest-card.js'

const projectId = 'card_1_ext'
const date = '2026-12-11'
const daily = { projectId, startDate: date, endDate: date }
const metrics = [
  { name: 'show_cnt', unit: 'count', hasData: false, value: '0' },
  { name: 'click_cnt', unit: 'count', hasData: true, value: '0' },
  { name: 'interact_rate', unit: 'ratio', hasData: true, value: '0.125' },
  { name: 'landing_stay_duration_avg', unit: 'second', hasData: true, value: 38.5 },
]

test('兴趣卡仅写入平台确认的值，保留真实零并换算百分数', () => {
  assert.deepEqual(douyinCardDailyValues({ ...daily, empty: true, metrics }, projectId, date), {})
  assert.deepEqual(douyinCardDailyValues({ ...daily, metrics }, projectId, date), {
    douyin_click_cnt: 0, douyin_interact_rate: 12.5, douyin_landing_stay_duration_avg: 38.5,
  })
})
test('兴趣卡拒绝错配项目、日期或单位', () => {
  assert.throws(() => douyinCardDailyValues({ ...daily, metrics }, 'wrong', date), /项目或日期/)
  assert.throws(() => douyinCardDailyValues({ ...daily, metrics }, projectId, '2026-12-10'), /项目或日期/)
  assert.throws(() => douyinCardDailyValues({ ...daily, metrics: [{ ...metrics[2], unit: 'count' }] }, projectId, date), /值或单位/)
})
