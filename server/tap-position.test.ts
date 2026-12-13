import assert from 'node:assert/strict'
import test from 'node:test'
import { createAnalytics } from './analytics.js'
import { openDatabase } from './db.js'
import { compareTapPosition, createTapPositionReader, summarizeTapPosition, writeTapPosition } from './tap-position.js'

const date = '2026-12-11'
const yesterday = '2026-12-10'
const ago = '2026-12-09'
const mergedAt = new Date('2026-12-11T08:30:00.000Z')
const liveAt = '2026-12-11T08:01:00.000Z'
const priorAt = '2026-12-10T08:15:00.000Z'
const liveHour = '2026-12-11T08:00:00.000Z'
const available = (impressions: number, clicks: number, sampledAt?: string) =>
  ({ status: 'available', impressions, clicks, ...(sampledAt && { sampledAt }) })
const missing = { status: 'missing' }
const notApplicable = { status: 'not_applicable', evidence: '官方后台明确提示该端不适用' }
const day = (date: string, android: object, ios: object) => ({ date, android, ios })
const report = (appId: string, sampledAt: string, ...points: ReturnType<typeof day>[]) => ({ appId, sampledAt, points })

function fixture() {
  const db = openDatabase(':memory:', { seedDemo: false })
  db.exec("INSERT INTO platforms(id,name,region,currency) VALUES('taptap','TapTap','CN','CNY')")
  for (const [id, appId] of [['demo-a','9000001'], ['missing-one','9000002'], ['zero','9000003']]) {
    db.prepare("INSERT INTO games(id,name,slug,status) VALUES(?,?,?,'operating')").run(id, id, id)
    db.prepare("INSERT INTO game_platforms(id,game_id,platform_id,platform_app_id,review_status) VALUES(?,?,'taptap',?,'live')")
      .run(id, id, appId)
  }
  return db
}

test('同批 Android / iOS 保留计数和采样时间，加权 CTR 而不平均，单缺和零分母各自独立', () => {
  const db = fixture()
  try {
    const written = writeTapPosition(db, [
      report('9000001', liveAt, day(date, available(225, 16, '2026-12-11T08:00:59.000Z'), available(1311, 471))),
      report('9000002', liveAt, day(date, available(40, 5), missing)),
      report('9000003', liveAt, day(date, available(0, 0), notApplicable)),
    ], mergedAt)
    assert.deepEqual(written.issues, [])
    assert.equal(written.daily, 3)
    assert.equal(written.hourly, 3)
    const rows = createTapPositionReader(db).daily(date, date, mergedAt)
    const sample = rows.find(row => row.app_id === '9000001')!
    assert.equal(sample.coverage, 'android+ios')
    assert.equal(sample.impressions, 1536)
    assert.equal(sample.clicks, 487)
    assert.equal(Number(sample.ctr?.toFixed(2)), 31.71)
    assert.equal(sample.android.sampled_at, '2026-12-11T08:00:59.000Z')
    const partial = rows.find(row => row.app_id === '9000002')!
    assert.equal(partial.coverage, 'android')
    assert.equal(partial.impressions, 40)
    assert.equal(partial.ios.impressions, null)
    assert.equal(partial.ctr, null)
    const zero = rows.find(row => row.app_id === '9000003')!
    assert.equal(zero.impressions, 0)
    assert.equal(zero.clicks, 0)
    assert.equal(zero.ctr, null)
    assert.equal(zero.ios.status, 'not_applicable')
    const portfolio = summarizeTapPosition(rows, 4)
    assert.equal(portfolio.ctr, null)
    assert.equal(portfolio.complete, 2)
    assert.equal(summarizeTapPosition([sample, zero], 3).ctr, 487 / 1536 * 100)
    assert.equal(portfolio.dual, 1)
    assert.equal(portfolio.android_only, 2)
    assert.equal(portfolio.ios.available, 1)
    assert.equal(portfolio.ios.not_applicable, 1)
    assert.equal(portfolio.ios.missing, 2)
    assert.equal(portfolio.measured, 3)
  } finally { db.close() }
})

test('同批缺数不借用旧端，原始档不伪造小时，重复写入幂等并拒绝同刻冲突', () => {
  const db = fixture()
  try {
    const sample = report('9000001', liveAt, day(ago, available(20, 2), available(90, 9)), day(date, available(225, 16), available(1311, 471)))
    assert.equal(writeTapPosition(db, [sample], mergedAt).daily, 2)
    assert.equal(writeTapPosition(db, [sample], mergedAt).daily, 0)
    assert.equal(writeTapPosition(db, [sample], mergedAt).hourly, 0)
    const sameMomentConflict = report('9000001', liveAt, day(date, available(1, 1), missing))
    assert.equal(writeTapPosition(db, [sameMomentConflict], mergedAt).skipped, 1)
    const crossedSide = report('9000001', liveAt, day(date, available(225, 16, '2026-12-11T07:59:00.000Z'), available(1311, 471)))
    assert.equal(writeTapPosition(db, [crossedSide], mergedAt).skipped, 1)
    const later = report('9000001', '2026-12-11T08:20:00.000Z', day(date, available(280, 24), missing))
    assert.equal(writeTapPosition(db, [later], mergedAt).daily, 1)
    const reader = createTapPositionReader(db)
    assert.equal(reader.daily(date, date, mergedAt)[0].impressions, 280)
    assert.equal(reader.daily(date, date, mergedAt)[0].ios.impressions, null)
    assert.equal(reader.hours(ago, ago, mergedAt).length, 0)
    assert.equal(reader.daily(ago, ago, mergedAt)[0].is_final, true)
    assert.equal(reader.hours(date, date, mergedAt)[0].impressions, 280)
    assert.equal(reader.hours(date, date, new Date(liveAt))[0].impressions, 1536)
    db.prepare("UPDATE game_platforms SET platform_app_id='9000001' WHERE game_id='zero'").run()
    assert.equal(reader.daily(date, date, mergedAt).length, 0)
    assert.equal(writeTapPosition(db, [later], mergedAt).skipped, 1)
  } finally { db.close() }
})

test('今日与昨日只比较同北京小时、同绑定和同覆盖，趋势保留真实当前值而不以昨日全天兜底', () => {
  const db = fixture()
  try {
    db.prepare(`INSERT INTO daily_metrics(game_id,platform_id,stat_date,is_final,impressions,extra_metrics_json)
      VALUES('demo-a','taptap',?,1,99999,'{"click_rate":30}')`).run(ago)
    db.prepare(`INSERT INTO hourly_metrics(game_id,platform_id,hour_start,sampled_at,stat_date,impressions,extra_metrics_json)
      VALUES('missing-one','taptap',?,?,?,99999,'{"click_rate":30}')`).run(liveHour, liveAt, date)
    writeTapPosition(db, [
      report('9000001', priorAt, day(yesterday, available(100, 10), available(300, 30))),
      report('9000001', liveAt, day(date, available(225, 16), available(1311, 471)), day(yesterday, available(800, 70), available(3100, 900))),
      report('9000002', priorAt, day(yesterday, available(50, 10), available(100, 20))),
      report('9000002', liveAt, day(date, missing, available(40, 5))),
      report('9000003', '2026-12-10T09:01:00.000Z', day(yesterday, available(9, 3), missing)),
      report('9000003', liveAt, day(date, available(0, 0), missing)),
    ], mergedAt)
    const analytics = createAnalytics(db, () => mergedAt)
    const platform = analytics.byPlatform('taptap', 'today')
    const find = (id: string) => platform.games.find(row => row.game_id === id)!
    assert.equal(find('demo-a').metrics.impressions, 1536)
    assert.equal(find('demo-a').metrics.position_clicks, 487)
    assert.equal(find('demo-a').tap_position?.comparison?.previous.impressions, 400)
    assert.equal(find('missing-one').tap_position?.comparison, undefined)
    assert.equal(find('zero').tap_position?.comparison, undefined)
    assert.equal(platform.tap_position_summary?.comparison?.comparable_games, 1)
    assert.equal(platform.tap_position_summary?.comparison?.previous.impressions, 400)
    assert.equal(platform.tap_position_summary?.android.available, 2)
    assert.equal(platform.tap_position_summary?.ios.available, 2)
    assert.equal(analytics.overview('today').tap_position_summary?.impressions, 1576)
    const before = analytics.byPlatform('taptap', 'day-before-yesterday')
    assert.equal(before.games.find(row => row.game_id === 'demo-a')?.tap_position?.legacy?.impressions, 99999)
    assert.equal(before.games.find(row => row.game_id === 'demo-a')?.metrics.impressions, null)
    const chart = analytics.byGame('missing-one', 'today')
    assert.equal(chart.trends[0].points[16].impressions, 40)
    assert.equal(chart.trends[0].points[16].tap_position_coverage, 'ios')
    assert.equal(chart.yesterday_hourly_trends?.[0]?.points[16].impressions, null)
    assert.equal(chart.paired_today_hourly_trends?.[0]?.points[16].impressions, null)
    const same = analytics.byGame('demo-a', 'today')
    assert.equal(same.yesterday_hourly_trends?.[0]?.points[16].impressions, 400)
    assert.equal(same.paired_today_hourly_trends?.[0]?.points[16].impressions, 1536)
    const reader = createTapPositionReader(db)
    const prior = reader.hours(yesterday, yesterday, mergedAt).find(row => row.app_id === '9000001')!
    const now = reader.hours(date, date, mergedAt).find(row => row.app_id === '9000001')!
    assert.equal(compareTapPosition(now, { ...prior, app_id: '111' }), null)
  } finally { db.close() }
})
