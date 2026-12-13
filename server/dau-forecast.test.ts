import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { applyForecast, getForecastInputs } from './dau-forecast.js'
import { openDatabase } from './db.js'

const today = '2026-12-03'
const yesterday = '2026-12-02'
const observed = '2026-12-03T09:15:00.000Z'
const now = new Date('2026-12-03T09:40:00.000Z')

function fixture(t: TestContext) {
  const db = openDatabase(':memory:', { seedDemo: false })
  t.after(() => db.close())
  db.exec(`
    INSERT INTO games (id, name, slug) VALUES ('dig', '挖矿', 'dig'), ('demo', '演示', 'demo'), ('missing', '缺数据', 'missing');
    INSERT INTO platforms (id, name) VALUES ('taptap', 'TapTap'), ('itch', 'itch.io');
    INSERT INTO game_platforms (id,game_id,platform_id,platform_app_id) VALUES
      ('dig-tap','dig','taptap','1001'), ('missing-tap','missing','taptap','1002'), ('demo-tap','demo','taptap','demo-test');
  `)
  const app = (game: string) => game === 'dig' ? '1001' : game === 'missing' ? '1002' : null
  const addDay = db.prepare(`
    INSERT INTO daily_metrics (game_id, platform_id, stat_date, is_final, dau, source) VALUES (?, ?, ?, ?, ?, ?)
  `)
  const addHour = db.prepare(`
    INSERT INTO hourly_metrics (game_id, platform_id, hour_start, sampled_at, stat_date, dau) VALUES (?, ?, ?, ?, ?, ?)
  `)
  const addAccountDay = db.prepare(`INSERT INTO tapdb_account_daily (game_id,app_id,stat_date,sampled_at,is_final,dau) VALUES (?,?,?,?,?,?)`)
  const addAccountHour = db.prepare(`INSERT INTO tapdb_account_hourly (game_id,app_id,hour_start,sampled_at,stat_date,dau) VALUES (?,?,?,?,?,?)`)
  const setLatestAccount = db.prepare(`UPDATE tapdb_account_daily SET sampled_at=?, estimated_dau=NULL WHERE game_id=? AND app_id=?
    AND stat_date=? AND sampled_at<? AND is_final=0`)
  return {
    db,
    daily: (game: string, date: string, dau: number | null, final = false, source = 'account', platform = 'taptap') => {
      const id = app(game)
      if (id && dau !== null && platform === 'taptap' && source === 'account') {
        addAccountDay.run(game,id,date,observed,Number(final),dau)
      } else addDay.run(game, platform, date, Number(final), dau, source)
    },
    hourly: (game: string, date: string, sampledAt: string, dau: number | null, platform = 'taptap', source = 'account') => {
      const id = app(game)
      const hour = sampledAt.slice(0, 13) + ':00:00.000Z'
      if (id && dau !== null && platform === 'taptap' && source === 'account') {
        addAccountHour.run(game,id,hour,sampledAt,date,dau)
        setLatestAccount.run(sampledAt,game,id,date,sampledAt)
      } else addHour.run(game, platform, hour, sampledAt, date, dau)
    },
  }
}

test('预测仅使用已核验的当日 TapTap 实测与历史定稿，后续缺测仍可保留前次实测', t => {
  const { db, daily, hourly } = fixture(t)
  daily('dig', today, 28)
  daily('dig', yesterday, 46, true)
  daily('dig', '2026-12-01', 9000, true, 'demo_sync')
  hourly('dig', '2026-12-01', '2026-12-01T08:01:00.000Z', 8000, 'taptap', 'legacy')
  daily('dig', '2026-11-30', 9000)
  daily('dig', '2026-11-29', 20, true)
  daily('dig', today, 80, false, 'itch_profile', 'itch')
  hourly('dig', today, observed, 28)
  hourly('dig', today, '2026-12-03T08:00:00.000Z', 25)
  hourly('dig', today, '2026-12-03T10:00:00.000Z', null)
  hourly('dig', yesterday, '2026-12-02T08:01:00.000Z', 9)
  hourly('dig', yesterday, '2026-12-02T09:59:00.000Z', 39)
  hourly('dig', '2026-11-29', '2026-11-29T02:00:00.000Z', 10)
  hourly('dig', today, observed, 80, 'itch')
  daily('demo', today, 90, false, 'demo_sync')
  hourly('demo', today, observed, 90)
  daily('missing', today, null)
  hourly('missing', today, observed, null)

  const [input, extra] = getForecastInputs(db, new Date('2026-12-03T10:10:00.000Z'))
  assert.equal(extra, undefined)
  assert.equal(input.sampledAt, observed)
  assert.equal(input.minEstimate, 28)
  assert.ok(input.baseline > input.dau && input.baseline < 70)
  assert.ok(input.maxEstimate >= input.baseline)
  assert.deepEqual(input.history, [
    { statDate: yesterday, finalDau: 46, sampledAt: '2026-12-02T08:01:00.000Z', dau: 9 },
    { statDate: '2026-11-29', finalDau: 20, sampledAt: null, dau: null },
  ])
  assert.deepEqual(input.intraday.map(sample => sample.dau), [28, 25])
})

test('预测遵守实测下限，异步旧样本及跨天预测无法覆盖，真实零值可入库', t => {
  const { db, daily, hourly } = fixture(t)
  daily('dig', today, 0)
  daily('dig', yesterday, 4, true)
  daily('missing', today, 0)
  hourly('dig', today, observed, 0)
  hourly('missing', today, observed, 0)
  const [input, noHistory] = getForecastInputs(db, now)
  assert.equal(noHistory.baseline, 0)
  assert.ok(applyForecast(db, noHistory, 0, now))
  assert.equal(applyForecast(db, input, -1, now), false)
  assert.equal(applyForecast(db, input, input.maxEstimate + 1, now), false)
  assert.equal(applyForecast(db, input, input.baseline, new Date('2026-12-03T16:01:00.000Z')), false)
  hourly('dig', today, '2026-12-03T10:30:00.000Z', 0)
  const newerTime = new Date('2026-12-03T10:40:00.000Z')
  assert.equal(applyForecast(db, input, input.baseline, newerTime), false)
  const [latest] = getForecastInputs(db, newerTime, 'dig')
  assert.ok(applyForecast(db, latest, latest.baseline, newerTime))
  const row = db.prepare("SELECT dau, estimated_dau FROM tapdb_account_daily WHERE game_id='dig' AND stat_date=?").get(today)
  assert.equal(row?.dau, 0)
  assert.equal(row?.estimated_dau, latest.baseline)
  const hourlyValue = db.prepare("SELECT estimated_dau FROM tapdb_account_hourly WHERE game_id='dig' AND sampled_at=?")
  assert.equal(hourlyValue.get(latest.sampledAt)?.estimated_dau, latest.baseline)
  assert.equal(hourlyValue.get(observed)?.estimated_dau, null)
  assert.equal(db.prepare("SELECT estimated_dau FROM tapdb_account_daily WHERE game_id='dig' AND stat_date=?").get(yesterday)?.estimated_dau, null)
})
