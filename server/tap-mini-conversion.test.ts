import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createAnalytics } from './analytics.js'
import { openDatabase } from './db.js'
import { createTapMiniConversionReader, tapMiniConversionPoints, tapMiniConversionRequest, writeTapMiniConversion } from './tap-mini-conversion.js'
import { writeTapPosition } from './tap-position.js'

const today = '2026-12-11'
const yesterday = '2026-12-10'
const observed = '2026-12-11T09:05:29.312Z'
const now = new Date('2026-12-11T09:15:00.000Z')
const asRate = (date: string, number: number, precise?: number, label = precise === undefined ? '-' : precise.toFixed(2) + '%') => ({
  metric: 'mini_conversion', period: { start_date: date, end_date: date }, in_error: false,
  series: [{ timestamp: date, values: { mini_app_start_rate: number, apk_install_rate: 88, click_rate: 95, mini_new_devices: 90 } }],
  highlights: [{ label: '小游戏平均启动率', value: label }],
  summary: { values: precise === undefined ? {} : { mini_app_start_rate: precise } },
})
function fixture() {
  const db = openDatabase(':memory:', { seedDemo: false })
  db.exec("INSERT INTO platforms(id,name,region,currency) VALUES ('taptap','TapTap','CN','CNY'),('wechat','微信','CN','CNY')")
  for (const [id, external] of [['demo-a','9000001'], ['demo-b','9000002']]) {
    db.prepare("INSERT INTO games(id,name,slug,status) VALUES(?,?,?,'operating')").run(id, id, id)
    db.prepare("INSERT INTO game_platforms(id,game_id,platform_id,platform_app_id,review_status) VALUES(?,?,'taptap',?,'live')")
      .run(id, id, external)
  }
  db.exec("INSERT INTO game_platforms(id,game_id,platform_id,platform_app_id,review_status) VALUES('wx','demo-a','wechat','wx','live')")
  return db
}

test('官方无端别小游戏启动查询校验实际统计日，精确日报优先，无法确认分母的零不展示', () => {
  assert.deepEqual(tapMiniConversionRequest(yesterday, today), { metric: 'mini_conversion', start_date: yesterday, end_date: today })
  assert.deepEqual(tapMiniConversionPoints(asRate(yesterday, 96, 96.15), yesterday, yesterday), [{ date:yesterday, rawRate:96.15 }])
  assert.deepEqual(tapMiniConversionPoints(asRate(today, 0), today, today), [{ date:today, rawRate:0 }])
  assert.deepEqual(tapMiniConversionPoints(asRate(today, 0, 0), today, today), [{ date:today, rawRate:0 }])
  assert.deepEqual(tapMiniConversionPoints(asRate(today, 42, 42, '-'), today, today), [])
  assert.deepEqual(tapMiniConversionPoints(asRate(yesterday, 88, 88), today, today), [])
  const foreignDate = asRate(today, 42, 42)
  foreignDate.series[0].timestamp = yesterday
  assert.deepEqual(tapMiniConversionPoints(foreignDate, today, today), [])
})

test('同日官方比率不过夜做今日卡，完整历史日报不补作小时点，不发明跨游戏转化率', () => {
  const db = fixture()
  try {
    const reports = [
      {appId:'9000001', sampledAt:observed, points:[{date:yesterday,rawRate:100},{date:today,rawRate:0}]},
      {appId:'9000002', sampledAt:observed, points:[{date:yesterday,rawRate:96.15}]},
    ]
    assert.deepEqual(writeTapMiniConversion(db, reports, now), { daily:3, hourly:1, unverifiedZero:1, issues:[] })
    assert.equal(writeTapMiniConversion(db, reports, now).daily, 0)
    const reader = createTapMiniConversionReader(db)
    assert.deepEqual(reader.hours(yesterday,yesterday,now), [])
    assert.equal(reader.daily(today,today,now,'demo-a')[0].state, 'unverified_zero')
    assert.equal(reader.daily(today,today,now,'demo-a')[0].rate, null)
    const analytics = createAnalytics(db, () => now)
    const rank = analytics.byPlatform('taptap','yesterday')
    assert.equal(rank.games.find(row=>row.game_id==='demo-a')?.metrics.mini_app_start_rate,100)
    assert.equal(rank.games.find(row=>row.game_id==='demo-b')?.metrics.mini_app_start_rate,96.15)
    assert.ok(!Object.hasOwn(rank.tap_position_summary!, 'mini_app_start_rate'))
    assert.ok(!Object.hasOwn(analytics.overview('yesterday').metrics, 'mini_app_start_rate'))
    assert.equal(analytics.byPlatform('taptap','7d').games[0].metrics.mini_app_start_rate,null)
    const game = analytics.byGame('demo-a','today')
    assert.equal(game.platforms.find(row=>row.platform_id==='taptap')?.metrics.mini_app_start_rate,null)
    assert.equal(game.platforms.find(row=>row.platform_id==='taptap')?.mini_conversion?.stat_date,today)
    assert.ok(!Object.hasOwn(game.platforms.find(row=>row.platform_id==='wechat')!.metrics,'mini_app_start_rate'))
    assert.ok(!game.yesterday_hourly_trends?.some(line=>line.points.some(point=>point.mini_app_start_rate!=null)))
    assert.equal(analytics.byGame('demo-a','7d').trends.find(row=>row.id==='taptap')?.points.find(point=>point.date===yesterday)?.mini_app_start_rate,100)
  } finally { db.close() }
})

test('正式分端点击率保留真实零点击，不将缺端点击率当全量', () => {
  const db = fixture()
  try {
    writeTapPosition(db, [
      {appId:'9000001', sampledAt:observed, points:[{date:today, android:{status:'available',impressions:100,clicks:0},
        ios:{status:'available',impressions:100,clicks:0}}]},
      {appId:'9000002', sampledAt:observed, points:[{date:today, android:{status:'available',impressions:500,clicks:50},
        ios:{status:'missing'}}]},
    ], now)
    const analytics = createAnalytics(db, () => now)
    const result = analytics.byPlatform('taptap','today')
    assert.equal(result.games.find(row=>row.game_id==='demo-a')?.metrics.click_rate,0)
    assert.equal(result.games.find(row=>row.game_id==='demo-b')?.metrics.click_rate,null)
    assert.equal(result.tap_position_summary?.ctr,null)
    assert.equal(result.tap_position_summary?.complete,1)
  } finally { db.close() }
})
