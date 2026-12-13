import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { writeTapDbAccountDau } from '../scripts/tapdb-account-dau.mjs'
import { createAnalytics } from './analytics.js'
import { applyForecast, getForecastInputs } from './dau-forecast.js'
import { openDatabase } from './db.js'
import { reportedDailyMetrics } from './tapdb-dau.js'

const day = '2026-12-10'
const sampledAt = '2026-12-10T14:03:00.000Z'
const now = new Date('2026-12-10T14:15:00.000Z')

function setup(t: TestContext) {
  const db = openDatabase(':memory:', { seedDemo: false })
  t.after(() => db.close())
  db.exec(`
    INSERT INTO games(id,name,slug) VALUES ('wall','示例游戏 A','wall'),('no-data','未取到报表','no-data'),('unknown','另一款','unknown');
    INSERT INTO platforms(id,name) VALUES ('taptap','TapTap'),('wechat','微信小游戏');
    INSERT INTO game_platforms(id,game_id,platform_id,platform_app_id) VALUES
      ('wall-tap','wall','taptap','1000471'),('missing-tap','no-data','taptap','1000472'),
      ('wall-wechat','wall','wechat','1000471');
    INSERT INTO daily_metrics(game_id,platform_id,stat_date,dau,estimated_dau,is_final,impressions,revenue,source) VALUES
      ('wall','taptap','2026-12-10',38,49,0,120,NULL,'taptap_dashboard'),
      ('wall','taptap','2026-12-09',38,NULL,1,100,1.2,'taptap_dashboard'),
      ('wall','taptap','2026-12-08',55,NULL,1,150,1.5,'taptap_dashboard'),
      ('no-data','taptap','2026-12-10',1400,1500,0,200,NULL,'taptap_dashboard'),
      ('wall','wechat','2026-12-10',6,NULL,0,NULL,NULL,'wechat_official_api');
    INSERT INTO hourly_metrics(game_id,platform_id,hour_start,sampled_at,stat_date,dau,estimated_dau,impressions) VALUES
      ('wall','taptap','2026-12-10T14:00:00.000Z','2026-12-10T14:10:00.000Z','2026-12-10',38,49,120),
      ('wall','taptap','2026-12-09T14:00:00.000Z','2026-12-09T14:07:00.000Z','2026-12-09',37,49,98);
  `)
  return db
}

test('TapTap 日活账户取代设备显示，设备和旧曝光原数、收益和其他平台保留', t => {
  const db = setup(t)
  const read = (clock = now) => createAnalytics(db, () => clock)
  assert.equal(read().byPlatform('taptap', 'today').games.find(row => row.game_id === 'wall')?.metrics.dau, null)
  const result = writeTapDbAccountDau(db, [{ appId: '1000471', sampledAt, points: [
    { date: day, dau: 79 }, { date: '2026-12-09', dau: 118 }, { date: '2026-12-08', dau: 134 },
    { date: '2026-12-07', dau: 100 },
  ] }], now)
  assert.deepEqual([result.daily, result.hourly, result.skipped], [4, 1, 0])
  const today = read().byPlatform('taptap', 'today')
  const wall = today.games.find(row => row.game_id === 'wall')?.metrics
  assert.deepEqual([wall?.dau, wall?.estimated_dau, wall?.impressions], [79, null, null])
  assert.equal(today.games.find(row => row.game_id === 'wall')?.tap_position?.legacy?.impressions, 120)
  assert.equal(db.prepare(`SELECT impressions FROM daily_metrics WHERE game_id='wall' AND platform_id='taptap' AND stat_date=?`).get(day)?.impressions, 120)
  assert.equal(today.games.find(row => row.game_id === 'no-data')?.metrics.dau, null)
  assert.equal(read().byPlatform('wechat', 'today').games.find(row => row.game_id === 'wall')?.metrics.dau, 6)
  const yesterday = read().byPlatform('taptap', 'yesterday').games.find(row => row.game_id === 'wall')?.metrics
  assert.deepEqual([yesterday?.dau, yesterday?.revenue], [118, 1.2])
  const older = db.prepare(`SELECT dau, dau_source FROM ${reportedDailyMetrics(db)} WHERE platform_id='taptap'
    AND game_id='wall' AND stat_date='2026-12-07'`).get()
  assert.deepEqual({ ...older }, { dau: 100, dau_source: 'taptap_tapdb_account' })
  assert.equal(db.prepare(`SELECT dau FROM daily_metrics WHERE game_id='wall' AND platform_id='taptap' AND stat_date='2026-12-09'`).get()?.dau, 38)
  const g = read().byGame('wall', 'today')
  const recorded = g.trends.find(line => line.id === 'taptap')?.points[22]
  assert.deepEqual([recorded?.dau, recorded?.dau_sampled_at, recorded?.impressions, recorded?.sampled_at],
    [79, sampledAt, null, '2026-12-10T14:10:00.000Z'])
  const noFakedPast = g.yesterday_hourly_trends?.find(line => line.id === 'taptap')?.points[22]
  assert.deepEqual([noFakedPast?.dau, noFakedPast?.impressions], [null, null])
  assert.equal(read(new Date('2026-12-10T14:05:00.000Z')).byGame('wall', 'today').trends[0].points[22].impressions, null)
  const [forecast] = getForecastInputs(db, now)
  assert.equal(forecast.dau, 79)
  assert.deepEqual(forecast.history.map(row => [row.finalDau,row.dau]), [[118,null],[134,null],[100,null]])
  assert.equal(applyForecast(db, forecast, forecast.baseline, now), true)
  assert.equal(read().byPlatform('taptap', 'today').games[0].metrics.estimated_dau, forecast.baseline)
  assert.equal(db.prepare(`SELECT estimated_dau FROM daily_metrics WHERE game_id='wall' AND platform_id='taptap' AND stat_date=?`).get(day)?.estimated_dau, 49)
})

test('TapDB 仅按唯一平台绑定及实际时间归属，拒绝冲突和未来、真实零不丢失', t => {
  const db = setup(t)
  const bad = writeTapDbAccountDau(db, [
    { appId:'0', sampledAt, points:[{date:day,dau:1}] },
    { appId:'1000471', sampledAt:'2026-12-10T15:00:00.000Z', points:[{date:day,dau:1}] },
    { appId:'1000471', sampledAt, points:[{date:'2026-12-11',dau:1},{date:day,dau:1},{date:day,dau:2}] },
  ], now)
  assert.deepEqual([bad.daily, bad.hourly, bad.skipped], [0,0,4])
  const beforeMidnight = '2026-12-10T15:54:00.000Z'
  const afterMidnight = '2026-12-10T16:06:00.000Z'
  const late = new Date('2026-12-10T16:07:00.000Z')
  writeTapDbAccountDau(db, [{ appId:'1000471', sampledAt:beforeMidnight, points:[{date:day,dau:79}] }], late)
  assert.equal(createAnalytics(db, () => late).byPlatform('taptap','yesterday').games.find(row => row.game_id === 'wall')?.metrics.dau,null)
  writeTapDbAccountDau(db, [{ appId:'1000471', sampledAt:afterMidnight, points:[{date:day,dau:80},{date:'2026-12-11',dau:0}] }], late)
  const stale = writeTapDbAccountDau(db, [{ appId:'1000471',sampledAt:beforeMidnight,points:[{date:day,dau:79}] }], late)
  assert.deepEqual([stale.daily,stale.hourly],[0,0])
  const data = createAnalytics(db, () => late)
  assert.equal(data.byPlatform('taptap','yesterday').games.find(row => row.game_id === 'wall')?.metrics.dau,80)
  assert.equal(data.byPlatform('taptap','today').games.find(row => row.game_id === 'wall')?.metrics.dau,0)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM tapdb_account_hourly').get()?.count, 2)
  db.exec(`INSERT INTO game_platforms (id,game_id,platform_id,platform_app_id) VALUES ('duplicate','unknown','taptap','1000471')`)
  const duplicate = writeTapDbAccountDau(db, [{ appId:'1000471',sampledAt:afterMidnight,points:[{date:'2026-12-11',dau:0}] }], late)
  assert.equal(duplicate.issues[0].reason,'应用绑定有歧义')
  assert.equal(data.byPlatform('taptap','today').games.find(row => row.game_id === 'wall')?.metrics.dau,null)
  assert.deepEqual(getForecastInputs(db,late),[])
})
