import assert from 'node:assert/strict'
import test from 'node:test'
import { createAnalytics } from './analytics.js'
import { openDatabase } from './db.js'
import { writeTapMiniConversion } from './tap-mini-conversion.js'
import { writeTapPosition } from './tap-position.js'

const date = '2026-12-11'
const yesterday = '2026-12-10'
const earlier = '2026-12-09'
const now = new Date('2026-12-11T09:45:00.000Z')
const liveAt = '2026-12-11T09:01:00.000Z'
const accountAt = '2026-12-11T09:04:00.000Z'
const priorAt = '2026-12-10T09:09:00.000Z'
const games = ['demo-a', 'missing-active', 'incomplete', 'off-hour', 'zero-active', 'zero-exposure', 'off-binding', 'nonfinal', 'late', 'previous-only']
const appId = (id: string) => String(9000001 + games.indexOf(id))

function fixture() {
  const db = openDatabase(':memory:', { seedDemo: false })
  db.exec("INSERT INTO platforms(id,name,region,currency) VALUES ('taptap','TapTap','CN','CNY'), ('itch','itch','US','USD')")
  for (const id of games) {
    db.prepare("INSERT INTO games(id,name,slug,status) VALUES(?,?,?,'operating')").run(id, id, id)
    db.prepare("INSERT INTO game_platforms(id,game_id,platform_id,platform_app_id,review_status) VALUES(?,?,'taptap',?,'live')")
      .run(id, id, appId(id))
  }
  function position(id: string, d: string, at: string, android: number, ios?: number, mode: 'both' | 'daily' | 'hourly' = 'both') {
    const done = writeTapPosition(db, [{ appId: appId(id), sampledAt: at, points: [{ date: d,
      android: { status: 'available', impressions: android, clicks: 0 },
      ios: ios === undefined ? { status: 'missing' } : { status: 'available', impressions: ios, clicks: 0 },
    }] }], now, mode)
    assert.deepEqual(done.issues, [])
  }
  function daily(id: string, d: string, at: string, dau: number, isFinal: number, app = appId(id)) {
    db.prepare('INSERT INTO tapdb_account_daily (game_id,app_id,stat_date,sampled_at,is_final,dau) VALUES (?,?,?,?,?,?)')
      .run(id, app, d, at, isFinal, dau)
  }
  function hourly(id: string, d: string, at: string, dau: number, hour = at.slice(0, 13) + ':00:00.000Z', app = appId(id)) {
    db.prepare('INSERT INTO tapdb_account_hourly (game_id,app_id,hour_start,sampled_at,stat_date,dau) VALUES (?,?,?,?,?,?)')
      .run(id, app, hour, at, d, dau)
  }
  return { db, position, hourly, daily, analytics: createAnalytics(db, () => now) }
}

test('TapTap 自定义转化使用同一北京小时真实配对，和原指标、不同平台隔离', () => {
  const { db, position, hourly, daily, analytics } = fixture()
  try {
    position('demo-a', date, liveAt, 300, 1425)
    hourly('demo-a', date, accountAt, 180)
    daily('demo-a', date, accountAt, 180, 0)
    assert.equal(writeTapMiniConversion(db, [{ appId: appId('demo-a'), sampledAt: liveAt,
      points: [{ date, rawRate: 82.35 }] }], now).hourly, 1)
    position('demo-a', yesterday, priorAt, 100, 900)
    hourly('demo-a', yesterday, priorAt, 100)
    position('missing-active', date, liveAt, 35, 65)
    daily('missing-active', date, liveAt, 40, 0) // No verified hourly observation.
    position('incomplete', date, liveAt, 100)
    hourly('incomplete', date, accountAt, 30)
    position('off-hour', date, liveAt, 100, 200)
    hourly('off-hour', date, '2026-12-11T08:09:00.000Z', 30)
    position('zero-active', date, liveAt, 8, 92)
    hourly('zero-active', date, accountAt, 0)
    position('zero-exposure', date, liveAt, 0, 0)
    hourly('zero-exposure', date, accountAt, 11)
    position('off-binding', date, liveAt, 9, 91)
    hourly('off-binding', date, accountAt, 30, undefined, appId('nonfinal'))
    position('off-binding', yesterday, priorAt, 9, 91)
    hourly('off-binding', yesterday, priorAt, 40)
    position('nonfinal', date, liveAt, 1, 79)
    hourly('nonfinal', date, '2026-12-11T08:59:00.000Z', 50, '2026-12-11T09:00:00.000Z') // Timestamp disagrees with bucket.
    position('late', date, '2026-12-11T08:03:00.000Z', 10, 20)
    hourly('late', date, '2026-12-11T08:05:00.000Z', 60)
    position('previous-only', yesterday, priorAt, 1, 79)
    hourly('previous-only', yesterday, priorAt, 50)
    db.exec(`INSERT INTO game_platforms(id,game_id,platform_id,platform_app_id,review_status) VALUES('demo-a-itch','demo-a','itch','1','live');
      INSERT INTO daily_metrics(game_id,platform_id,stat_date,is_final,impressions,dau) VALUES('demo-a','itch','${date}',0,100,400);
      INSERT INTO daily_metrics(game_id,platform_id,stat_date,is_final,impressions,dau) VALUES('incomplete','taptap','${date}',0,7654,999);`)

    const board = analytics.byPlatform('taptap', 'today')
    const row = (id: string) => board.games.find(item => item.game_id === id)!
    assert.equal(row('demo-a').metrics.active_exposure_rate, 180 / 1725 * 100)
    assert.equal(row('demo-a').active_exposure?.sampled_at, accountAt)
    assert.equal(row('demo-a').active_exposure?.comparison?.previous.rate, 10)
    assert.equal(row('demo-a').metrics.mini_app_start_rate, 82.35)
    assert.equal(row('demo-a').metrics.dau, 180)
    assert.equal(row('demo-a').metrics.click_rate, 0)
    assert.equal(row('zero-active').metrics.active_exposure_rate, 0)
    assert.equal(row('late').metrics.active_exposure_rate, 200)
    for (const id of ['missing-active', 'incomplete', 'off-hour', 'zero-exposure', 'off-binding', 'nonfinal', 'previous-only']) {
      assert.equal(row(id).metrics.active_exposure_rate, null, id)
      assert.equal(row(id).active_exposure?.matched, 0, id)
    }
    assert.equal(board.tap_active_exposure_summary?.matched, 2)
    assert.equal(board.tap_active_exposure_summary?.expected, games.length)
    assert.equal(board.tap_active_exposure_summary?.active, 180)
    assert.equal(board.tap_active_exposure_summary?.impressions, 1825)
    assert.equal(board.tap_active_exposure_summary?.rate, 180 / 1825 * 100)
    assert.equal(board.tap_active_exposure_summary?.comparison?.current.impressions, 1725)
    assert.equal(board.tap_active_exposure_summary?.comparison?.previous.impressions, 1000)
    assert.equal(board.trends.find(item => item.id === 'demo-a')?.points[0].active_exposure_rate, 180 / 1725 * 100)
    assert.equal(analytics.overview('today').tap_active_exposure_summary?.rate, 180 / 1825 * 100)
    assert.equal(analytics.byPlatform('all', 'today').tap_active_exposure_summary?.rate, 180 / 1825 * 100)
    assert.equal(analytics.byPlatform('itch', 'today').tap_active_exposure_summary, undefined)
    assert.equal(analytics.byPlatform('itch', 'today').games[0].metrics.dau, 400)

    const detail = analytics.byGame('demo-a', 'today')
    assert.equal(detail.platforms.find(item => item.platform_id === 'taptap')?.metrics.active_exposure_rate, 180 / 1725 * 100)
    assert.equal(detail.trends.find(item => item.id === 'taptap')?.points[17].active_exposure_rate, 180 / 1725 * 100)
    assert.equal(detail.yesterday_hourly_trends?.find(item => item.id === 'taptap')?.points[17].active_exposure_rate, 10)
    const unmatched = analytics.byGame('off-binding', 'today')
    assert.equal(unmatched.yesterday_hourly_trends?.[0].points[17].active_exposure_rate, null)
    assert.equal(unmatched.paired_today_hourly_trends?.[0].points[17].active_exposure_rate, null)
  } finally { db.close() }
})

test('今天最新快照覆盖旧档，午夜前实测不会挂在今天日期上', () => {
  const { db, position, hourly, analytics } = fixture()
  try {
    const previousBeijingDay = '2026-12-10T15:59:00.000Z'
    const thisBeijingDay = '2026-12-10T16:03:00.000Z'
    position('demo-a', date, thisBeijingDay, 100, 200)
    hourly('demo-a', date, thisBeijingDay, 42)
    position('off-hour', date, thisBeijingDay, 90, 110)
    hourly('off-hour', date, previousBeijingDay, 27, '2026-12-10T16:00:00.000Z')
    position('demo-a', date, liveAt, 300, 1425)

    const byPlatform = analytics.byPlatform('taptap', 'today')
    assert.equal(byPlatform.games.find(item => item.game_id === 'demo-a')?.metrics.active_exposure_rate, null)
    assert.equal(byPlatform.games.find(item => item.game_id === 'off-hour')?.metrics.active_exposure_rate, null)
    const game = analytics.byGame('demo-a', 'today')
    assert.equal(game.platforms[0].metrics.active_exposure_rate, null)
    assert.equal(game.trends[0].points[0].active_exposure_rate, 42 / 300 * 100)
    assert.equal(game.trends[0].points[17].active_exposure_rate, null)
    assert.equal(analytics.byGame('off-hour', 'today').trends[0].points[0].active_exposure_rate, null)
  } finally { db.close() }
})

test('日档非双边结算不参与，多日按同游戏同日的计数求和而不是平均百分比', () => {
  const { db, position, hourly, daily, analytics } = fixture()
  try {
    position('demo-a', date, liveAt, 300, 1425)
    hourly('demo-a', date, accountAt, 180)
    position('demo-a', yesterday, liveAt, 95, 5)
    daily('demo-a', yesterday, accountAt, 50, 1)
    position('demo-a', earlier, liveAt, 1000, 0)
    daily('demo-a', earlier, accountAt, 200, 0)
    position('nonfinal', yesterday, priorAt, 20, 10)
    daily('nonfinal', yesterday, accountAt, 15, 1)
    position('missing-active', yesterday, liveAt, 10, 5)
    position('nonfinal', date, liveAt, 20, 10, 'daily')
    hourly('nonfinal', date, accountAt, 10)

    const byPlatform = analytics.byPlatform('taptap', '7d')
    assert.equal(byPlatform.tap_active_exposure_summary?.matched, 2)
    assert.equal(byPlatform.tap_active_exposure_summary?.expected, 70)
    assert.equal(byPlatform.tap_active_exposure_summary?.active, 230)
    assert.equal(byPlatform.tap_active_exposure_summary?.impressions, 1825)
    assert.equal(byPlatform.tap_active_exposure_summary?.rate, 230 / 1825 * 100)
    assert.equal(byPlatform.games.find(item => item.game_id === 'demo-a')?.active_exposure?.rate, 230 / 1825 * 100)
    assert.equal(analytics.byGame('demo-a', '7d').trends[0].points.find(row => row.date === earlier)?.active_exposure_rate, null)
    assert.equal(analytics.byPlatform('taptap', 'yesterday').tap_active_exposure_summary?.rate, 50)
    assert.equal(analytics.byPlatform('taptap', 'yesterday').tap_active_exposure_summary?.comparison, undefined)
    assert.equal(analytics.byPlatform('taptap', 'day-before-yesterday').tap_active_exposure_summary?.rate, null)
  } finally { db.close() }
})
