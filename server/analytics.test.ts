import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { AnalyticsOverview, GameAnalytics, Platform, PlatformAnalytics, Rule } from '../shared/model.js'
import { createAnalytics, evaluateRule } from './analytics.js'
import { createApp } from './app.js'
import { calendarDate, openDatabase } from './db.js'

const db = openDatabase(':memory:')
let server: Server
let origin: string

before(async () => {
  await new Promise<void>(resolve => { server = createApp(db).listen(0, '127.0.0.1', resolve) })
  origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
})
after(async () => {
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  db.close()
})

async function request<T = void>(path: string, status = 200, method = 'GET', data?: unknown) {
  const response = await fetch(origin + '/api' + path, {
    method,
    ...(data === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }),
  })
  const payload = response.status === 204 ? undefined : await response.json()
  assert.equal(response.status, status, JSON.stringify(payload))
  return payload as T
}

test('考核支持四类比较符与达标、接近、未达标、缺测状态', () => {
  const rule: Rule = {
    id: 'test', metric_key: 'dau', metric_label: '日活', operator: '>=',
    target_value: 100, warning_value: 80, unit: '人', description: null,
  }
  assert.equal(evaluateRule(rule, 100).status, 'pass')
  assert.equal(evaluateRule(rule, 80).status, 'warning')
  assert.equal(evaluateRule(rule, 79).status, 'fail')
  assert.equal(evaluateRule(rule, 80).progress_percent, 80)
  assert.equal(evaluateRule({ ...rule, operator: '>' }, 100).status, 'warning')
  assert.equal(evaluateRule({ ...rule, operator: '<=', warning_value: 120 }, 100).status, 'pass')
  assert.equal(evaluateRule({ ...rule, operator: '<', warning_value: 120 }, 99).status, 'pass')
  assert.equal(evaluateRule({ ...rule, operator: '<', warning_value: 120 }, 120).status, 'warning')
  assert.equal(evaluateRule({ ...rule, operator: '<', warning_value: 120 }, 121).status, 'fail')
  assert.equal(evaluateRule({ ...rule, warning_value: null }, 0).status, 'fail')
  assert.equal(evaluateRule(rule, null).status, null)
  assert.equal(evaluateRule(rule, null).progress_percent, null)
})

test('按平台聚合按日活排行，保留趋势与扩展指标考核，跨币种按人民币汇总', async () => {
  const analytics = await request<PlatformAnalytics>('/analytics/by-platform?platform_id=taptap&range=today')
  assert.deepEqual(analytics.dates, [calendarDate()])
  assert.equal(analytics.games.length, 4)
  assert.equal(analytics.games[0].game_id, 'fog-diner')
  const row = analytics.games[0]
  const expected = db.prepare("SELECT dau, estimated_dau, revenue FROM daily_metrics WHERE game_id = 'fog-diner' AND platform_id = 'taptap' AND stat_date = ?").get(calendarDate())
  assert.equal(row.metrics.dau, expected?.dau)
  assert.equal(row.metrics.estimated_dau, expected?.estimated_dau)
  assert.equal(row.metrics.revenue, expected?.revenue)
  assert.equal(analytics.trends[0].points[0].dau, expected?.dau)
  assert.equal(analytics.trends[0].points[0].is_partial, true)
  const assessment = row.assessments[0]
  assert.equal(assessment.rules.find(rule => rule.metric_key === 'rating')?.status, 'pass')
  assert.equal(assessment.rules.find(rule => rule.metric_key === 'click_rate')?.status, 'warning')
  assert.ok(analytics.games.some(game => game.assessments[0].kpi_summary.fail > 0))

  const all = await request<PlatformAnalytics>('/analytics/by-platform?platform_id=all&range=7d')
  const courier = all.games.find(game => game.game_id === 'star-courier')!
  const allTotals = db.prepare("SELECT SUM(revenue_cny) AS revenue FROM daily_metrics WHERE game_id = 'star-courier' AND stat_date BETWEEN ? AND ?").get(calendarDate(-6), calendarDate())
  assert.equal(courier.assessments.length, 4)
  assert.equal(courier.metrics.revenue, null)
  assert.ok(Math.abs(courier.metrics.revenue_cny! - Number(allTotals?.revenue)) < 0.001)
  assert.ok(all.trends.every(trend => trend.points.length === 7))
  await request('/analytics/by-platform?platform_id=missing', 404)
  await request('/analytics/by-platform?range=2d', 400)
})

test('平台排行的前天基线只读取对应自然日的游戏指标', async () => {
  const baseline = await request<PlatformAnalytics>('/analytics/by-platform?platform_id=taptap&range=day-before-yesterday')
  const date = calendarDate(-2)
  assert.equal(baseline.range, 'day-before-yesterday')
  assert.equal(baseline.start_date, date)
  assert.equal(baseline.end_date, date)
  assert.deepEqual(baseline.dates, [date])
  const metrics = baseline.games.find(game => game.game_id === 'fog-diner')!.metrics
  const expected = db.prepare(`SELECT dau FROM daily_metrics
    WHERE game_id = 'fog-diner' AND platform_id = 'taptap' AND stat_date = ?`).get(date)
  assert.equal(metrics.dau, expected?.dau)
  assert.equal(metrics.estimated_dau, null)
  assert.equal(baseline.trends.find(game => game.id === 'fog-diner')?.points[0].is_partial, false)
  await request('/analytics/overview?range=day-before-yesterday', 400)
  await request('/analytics/by-game?game_id=fog-diner&range=day-before-yesterday', 400)
})

test('按游戏聚合已上架平台，按日期输出发布打点和分平台趋势', async () => {
  const prefix = '/analytics/by-game?game_id=fog-diner&range='
  const week = await request<GameAnalytics>(prefix + '7d')
  assert.deepEqual(week.platforms.map(row => row.platform_id), ['taptap', 'wechat', 'xiaohongshu'])
  assert.equal(week.trends.length, week.platforms.length)
  assert.equal(week.trends[0].points.length, 7)
  assert.equal(week.yesterday_hourly_trends, undefined)
  assert.equal(week.platforms.find(row => row.platform_id === 'taptap')?.metrics.store_pv, undefined)
  assert.ok(week.platforms.every(row => row.metrics.estimated_dau! > 0 && row.rules.length > 0))
  assert.deepEqual(week.release_markers, [{ version_code: 'v1.2.0', title: '体验与稳定性更新', released_date: calendarDate(-4) }])
  const month = await request<GameAnalytics>(prefix + '30d')
  assert.deepEqual(month.release_markers.map(marker => marker.version_code), ['v1.1.0', 'v1.2.0'])
  assert.ok(month.release_markers.every(marker => month.trends[0].points.some(point => point.date === marker.released_date && point.dau !== null)))
  assert.ok(month.trends[0].points[26].dau! > month.trends[0].points[20].dau!)
  const today = await request<GameAnalytics>(prefix + 'today')
  assert.equal(today.trend_hours?.length, 24)
  assert.ok(today.trends[0].points.every(point => point.dau === null))
  assert.ok(today.yesterday_hourly_trends?.every(line => line.points.every(point => point.dau === null && point.sampled_at === undefined)))
  assert.deepEqual(today.release_markers, [])
  const base = '/games/fog-diner/versions'
  await request(base, 201, 'POST', { version_code: 'v1.2.1', title: '今日补丁', status: 'released', released_date: calendarDate() })
  await request(base, 201, 'POST', { version_code: 'v1.3.1', status: 'planned', released_date: calendarDate() })
  const afterRelease = await request<GameAnalytics>(prefix + '7d')
  assert.deepEqual(afterRelease.release_markers.map(marker => marker.version_code), ['v1.2.0', 'v1.2.1'])
  assert.deepEqual((await request<GameAnalytics>('/analytics/by-game?game_id=paper-expedition')).platforms, [])
  await request('/analytics/by-game?game_id=missing', 404)
  await request(prefix + 'yesterday', 400)
})

test('游戏今日趋势按北京小时对齐昨日快照，保留空档、0 和 Playgama UTC 统计日', () => {
  const database = openDatabase(':memory:', { seedDemo: false })
  try {
    database.exec(`
      INSERT INTO games (id, name, slug) VALUES ('demo', '游戏', 'demo');
      INSERT INTO platforms (id, name) VALUES ('taptap', 'TapTap'), ('playgama-sandbox', 'Playgama 沙盒');
      INSERT INTO game_platforms (id, game_id, platform_id) VALUES
        ('tap-demo', 'demo', 'taptap'), ('pg-demo', 'demo', 'playgama-sandbox');
      UPDATE game_platforms SET platform_app_id = 'demo-demo' WHERE id = 'tap-demo';
      INSERT INTO daily_metrics (game_id, platform_id, stat_date, dau, extra_metrics_json) VALUES
        ('demo', 'taptap', '2026-12-03', 12, '{"store_pv":8,"mini_new_devices":0,"click_rate":4.25}'),
        ('demo', 'playgama-sandbox', '2026-12-02', NULL, '{"sandbox_30s_sessions_utc":5}'),
        ('demo', 'playgama-sandbox', '2026-12-03', NULL, '{"sandbox_30s_sessions_utc":20}');
      INSERT INTO hourly_metrics (game_id, platform_id, hour_start, sampled_at, stat_date, dau, extra_metrics_json) VALUES
        ('demo', 'taptap', '2026-12-01T15:00:00.000Z', '2026-12-01T15:20:00.000Z', '2026-12-01', 88, NULL),
        ('demo', 'taptap', '2026-12-01T21:00:00.000Z', '2026-12-01T21:14:00.000Z', '2026-12-02', 0, '{"store_pv":5,"click_rate":0}'),
        ('demo', 'playgama-sandbox', '2026-12-01T23:00:00.000Z', '2026-12-01T23:16:00.000Z', '2026-12-01', NULL, '{"sandbox_30s_sessions_utc":3}'),
        ('demo', 'playgama-sandbox', '2026-12-02T00:00:00.000Z', '2026-12-02T00:15:00.000Z', '2026-12-02', NULL, '{"sandbox_30s_sessions_utc":2}'),
        ('demo', 'taptap', '2026-12-02T15:00:00.000Z', '2026-12-02T15:20:00.000Z', '2026-12-02', 99, NULL),
        ('demo', 'taptap', '2026-12-02T21:00:00.000Z', '2026-12-02T21:20:00.000Z', '2026-12-03', 0, '{"store_pv":0,"mini_new_devices":0}'),
        ('demo', 'taptap', '2026-12-02T23:00:00.000Z', '2026-12-02T23:42:00.000Z', '2026-12-03', 7, NULL),
        ('demo', 'playgama-sandbox', '2026-12-02T23:00:00.000Z', '2026-12-02T23:30:00.000Z', '2026-12-02', NULL, '{"sandbox_30s_sessions_utc":5}'),
        ('demo', 'playgama-sandbox', '2026-12-03T00:00:00.000Z', '2026-12-03T00:20:00.000Z', '2026-12-03', NULL, '{"sandbox_30s_sessions_utc":20}');
    `)
    let time = '2026-12-02T23:40:00.000Z'
    const analytics = createAnalytics(database, () => new Date(time))
    const today = analytics.byGame('demo', 'today')
    assert.equal(today.start_date, '2026-12-03')
    assert.deepEqual([today.trend_hours?.[0], today.trend_hours?.[23]], ['2026-12-02T16:00:00.000Z', '2026-12-03T15:00:00.000Z'])
    const tapCard = today.platforms.find(row => row.platform_id === 'taptap')?.metrics
    assert.deepEqual([tapCard?.dau, tapCard?.store_pv, tapCard?.mini_new_devices, tapCard?.click_rate], [12, 8, 0, 4.25])
    const tap = today.trends.find(line => line.id === 'taptap')!
    assert.deepEqual(tap.points.flatMap(point => point.dau ?? []), [0])
    assert.equal(tap.points[5].sampled_at, '2026-12-02T21:20:00.000Z')
    assert.deepEqual([tap.points[5].store_pv, tap.points[5].mini_new_devices, tap.points[5].click_rate], [0, 0, null])
    assert.equal(tap.points[6].dau, null)
    assert.equal(tap.points[7].sampled_at, undefined)
    const yesterdayTap = today.yesterday_hourly_trends?.find(line => line.id === 'taptap')
    assert.deepEqual(yesterdayTap?.points.map(point => point.date), today.trend_hours)
    assert.deepEqual(yesterdayTap?.points.flatMap(point => point.dau ?? []), [0, 99])
    assert.equal(yesterdayTap?.points[5].sampled_at, '2026-12-01T21:14:00.000Z')
    assert.equal(yesterdayTap?.points[5].stat_date, '2026-12-02')
    assert.deepEqual([yesterdayTap?.points[5].store_pv, yesterdayTap?.points[5].mini_new_devices, yesterdayTap?.points[5].click_rate], [5, null, 0])
    assert.equal(yesterdayTap?.points[6].sampled_at, undefined)
    const playgama = today.platforms.find(row => row.platform_id === 'playgama-sandbox')
    assert.equal(playgama?.stat_date, '2026-12-02')
    assert.equal(playgama?.metrics.sandbox_30s_sessions_utc, 5)

    time = '2026-12-03T00:40:00.000Z'
    const afterUtcMidnight = analytics.byGame('demo', 'today')
    const pg = afterUtcMidnight.trends.find(line => line.id === 'playgama-sandbox')!
    assert.deepEqual(pg.points.slice(7, 9).map(point => point.stat_date), ['2026-12-02', '2026-12-03'])
    const yesterdayPg = afterUtcMidnight.yesterday_hourly_trends?.find(line => line.id === 'playgama-sandbox')
    assert.deepEqual(yesterdayPg?.points.slice(7, 9).map(point => point.stat_date), ['2026-12-01', '2026-12-02'])
    assert.deepEqual(yesterdayPg?.points.slice(7, 9).map(point => point.sandbox_30s_sessions_utc), [3, 2])
    assert.equal(afterUtcMidnight.platforms.find(row => row.platform_id === 'playgama-sandbox')?.metrics.sandbox_30s_sessions_utc, 20)
  } finally { database.close() }
})

test('总览区分实时预计，按完结日比较过去 7 日，版本仅提醒真实落后', async () => {
  db.prepare("INSERT INTO sync_logs (id, trigger_type, status, started_at) VALUES ('phase2-log', 'manual', 'success', ?)").run(calendarDate())
  const today = await request<AnalyticsOverview>('/analytics/overview?range=today')
  const expected = db.prepare(`
    SELECT SUM(estimated_dau) FILTER (WHERE is_final = 0) AS estimated,
      SUM(impressions) AS impressions, SUM(dau) AS dau, SUM(revenue_cny) AS revenue, AVG(rating) AS rating,
      AVG(avg_playtime_sec) AS playtime FROM daily_metrics WHERE stat_date = ?
  `).get(calendarDate())
  assert.equal(today.metrics.estimated_dau, expected?.estimated)
  assert.equal(today.metrics.impressions, expected?.impressions)
  assert.equal(today.metrics.dau, expected?.dau)
  assert.ok(Math.abs(today.metrics.revenue_cny! - Number(expected?.revenue)) < 0.001)
  assert.ok(Math.abs(today.metrics.rating! - Number(expected?.rating)) < 0.001)
  assert.equal(today.metrics.avg_playtime_sec, expected?.playtime)
  assert.equal(today.open_task_count, 10)
  assert.equal(today.last_sync?.status, 'success')
  const anomalies = today.reminders.filter(row => row.type === 'anomaly')
  assert.deepEqual(anomalies.map(row => row.metric), ['dau', 'revenue_cny'])
  assert.ok(anomalies.every(row => row.game_id === 'fog-diner' && row.platform_id === 'taptap'
    && row.date === calendarDate(-1) && row.change_percent > 25))
  const versionAlerts = today.reminders.filter(row => row.type === 'version')
  assert.deepEqual(versionAlerts.map(row => row.platform_id), ['wechat', 'xiaohongshu'])
  assert.ok(today.reminders.some(row => row.type === 'kpi' && row.rule.status === 'fail'))
  assert.ok(today.reminders.some(row => row.type === 'kpi' && row.rule.status === 'warning'))

  db.exec("UPDATE game_platforms SET live_version = 'v1.10.0' WHERE game_id = 'fog-diner' AND platform_id = 'wechat'")
  const yesterday = await request<AnalyticsOverview>('/analytics/overview?range=yesterday')
  assert.equal(yesterday.start_date, calendarDate(-1))
  assert.equal(yesterday.metrics.estimated_dau, null)
  assert.ok(yesterday.metrics.d1_retention! > 0)
  assert.ok(!yesterday.reminders.some(row => row.type === 'version' && row.platform_id === 'wechat'))
  db.exec("UPDATE game_platforms SET live_version = 'v1.1.0' WHERE game_id = 'fog-diner' AND platform_id = 'wechat'")
})

test('异动超过负向 25% 才提醒，零均值略过', async () => {
  db.prepare(`
    UPDATE daily_metrics SET dau = 100, revenue_cny = 0
    WHERE game_id = 'star-courier' AND platform_id = 'steam' AND stat_date BETWEEN ? AND ?
  `).run(calendarDate(-8), calendarDate(-2))
  const update = db.prepare(`
    UPDATE daily_metrics SET dau = ?, revenue_cny = 10
    WHERE game_id = 'star-courier' AND platform_id = 'steam' AND stat_date = ?
  `)
  async function alerts(dau: number) {
    update.run(dau, calendarDate(-1))
    return (await request<AnalyticsOverview>('/analytics/overview')).reminders.filter(row =>
      row.type === 'anomaly' && row.game_id === 'star-courier' && row.platform_id === 'steam')
  }
  assert.deepEqual(await alerts(75), [])
  assert.deepEqual((await alerts(74)).map(row => row.type === 'anomaly' && [row.metric, row.change_percent]), [['dau', -26]])
})

test('平台新增和更新，考核规则增删改与阈值校验', async () => {
  const created = await request<Platform>('/platforms', 201, 'POST', { id: 'google-play', name: 'Google Play', region: 'GLOBAL', currency: 'usd' })
  assert.deepEqual(created, { id: 'google-play', name: 'Google Play', region: 'GLOBAL', currency: 'USD', enabled: 1, kpi_rules: [] })
  await request('/platforms', 409, 'POST', { name: '重复', id: 'google-play' })
  await request('/platforms', 400, 'POST', { name: '保留标识', id: 'all' })
  await request('/platforms/missing', 404, 'PATCH', { enabled: false })
  const platform = '/platforms/google-play'
  const edited = await request<Platform>(platform, 200, 'PATCH', { currency: 'JPY', enabled: false })
  assert.equal(edited.currency, 'JPY')
  assert.equal(edited.enabled, 0)

  const rule = await request<Rule>(platform + '/kpi-rules', 201, 'POST', { metric_key: 'crash_rate', metric_label: '崩溃率', operator: '<=', target_value: 1, warning_value: 2, unit: '%' })
  const path = '/kpi-rules/' + rule.id
  await request(path, 400, 'PATCH', { warning_value: 0 })
  const updated = await request<Rule>(path, 200, 'PATCH', { operator: '<', warning_value: null, target_value: 0.8 })
  assert.equal(updated.metric_key, 'crash_rate')
  assert.equal(updated.operator, '<')
  assert.equal(updated.warning_value, null)
  assert.equal((await request<Platform[]>('/platforms')).find(row => row.id === created.id)?.kpi_rules[0].target_value, 0.8)
  await request(path, 204, 'DELETE')
  await request(path, 404, 'DELETE')
  assert.deepEqual((await request<Platform[]>('/platforms')).find(row => row.id === created.id)?.kpi_rules, [])
})

test('itch.io 北京时间按日计算新增，昨日同小时取同项目有效数据，缺样与计数修正留空', () => {
  const local = openDatabase(':memory:')
  try {
    local.exec(`
      INSERT INTO platforms (id, name, currency) VALUES ('itch', 'itch.io', 'USD');
      INSERT INTO game_platforms (id, game_id, platform_id) VALUES
        ('itch-fog', 'fog-diner', 'itch'), ('itch-star', 'star-courier', 'itch'), ('itch-paper', 'paper-expedition', 'itch');
    `)
    const sample = local.prepare(`INSERT INTO hourly_metrics
      (game_id,platform_id,stat_date,hour_start,sampled_at,extra_metrics_json) VALUES(?,'itch',?,?,?,?)`)
    function write(id: string, date: string, time: string, views: number, downloads: number) {
      sample.run(id,date,time.slice(0,13) + ':00:00.000Z',time,JSON.stringify({itch_total_views:views,itch_total_downloads:downloads,itch_total_purchases:0}))
    }
    write('fog-diner','2026-12-06','2026-12-05T16:19:00.000Z',30,3)
    write('fog-diner','2026-12-06','2026-12-06T08:19:00.000Z',40,3)
    write('fog-diner','2026-12-06','2026-12-06T15:19:00.000Z',50,4)
    write('fog-diner','2026-12-07','2026-12-06T16:19:00.000Z',51,4)
    write('fog-diner','2026-12-07','2026-12-07T07:19:00.000Z',58,2)
    write('fog-diner','2026-12-07','2026-12-07T08:19:00.000Z',62,5)
    write('star-courier','2026-12-07','2026-12-07T08:19:00.000Z',500,0)
    write('paper-expedition','2026-12-07','2026-12-06T16:19:00.000Z',1,0)
    write('paper-expedition','2026-12-07','2026-12-07T08:19:00.000Z',1,0)
    const analytics = createAnalytics(local, () => new Date('2026-12-07T09:00:00Z'))
    const period = analytics.byPlatform('itch','today')
    assert.deepEqual(period.games.map(game => [game.game_id,game.metrics.itch_daily_views]),
      [['fog-diner',11],['paper-expedition',0],['star-courier',null]])
    assert.equal(period.games[0].metrics.itch_daily_downloads,null)
    assert.equal(period.games[0].metrics.itch_daily_purchases,0)
    assert.equal(period.games[0].counter?.comparison?.previous.metrics.itch_daily_views,10)
    const week = analytics.byPlatform('itch','7d')
    assert.deepEqual(week.trends[0].points.map(point => point.itch_daily_views),[null,null,null,null,null,20,11])
    assert.equal(week.games[0].metrics.itch_daily_views,31)
    assert.ok(!JSON.stringify(week).includes('itch_total_views'))
    assert.equal(analytics.byGame('fog-diner','today').trends.find(x => x.id === 'itch')?.points[16].itch_daily_views,11)
    assert.equal(analytics.byGame('fog-diner','today').yesterday_hourly_trends?.find(x => x.id === 'itch')?.points[16].itch_daily_views,10)
  } finally { local.close() }
})

test('B站宣传视频逐BV日增，按同小时的相同有效稿件集对比，隐藏旧稿与计数回退排除', () => {
  const database = openDatabase(':memory:')
  try {
    database.exec(`
      INSERT INTO platforms (id,name) VALUES ('bilibili-video','B站宣传视频');
      INSERT INTO game_platforms (id,game_id,platform_id) VALUES ('vid-fog','fog-diner','bilibili-video');
      INSERT INTO bilibili_videos (bvid,binding_id,is_public,first_published_at) VALUES
        ('old','vid-fog',1,NULL),('new','vid-fog',1,'2026-12-07T06:45:00.000Z'),
        ('unknown','vid-fog',1,NULL),('hidden','vid-fog',0,NULL),('corrected','vid-fog',1,NULL),
        ('wrong-hour','vid-fog',1,NULL),('old-release','vid-fog',1,'2026-12-07T06:45:00.000Z');
    `)
    const write = database.prepare(`INSERT INTO bilibili_video_samples
      (bvid,stat_date,hour_start,sampled_at,title,metrics_json) VALUES(?,?,?,?,?,?)`)
    function sample(id: string, date: string, time: string, views: number, likes = 0) {
      write.run(id,date,time.slice(0,13)+':00:00.000Z',time,id,JSON.stringify({video_total_views:views,video_total_likes:likes}))
    }
    for (const id of ['old','hidden','wrong-hour']) {
      sample(id,'2026-12-06','2026-12-05T16:00:00.000Z',800)
      sample(id,'2026-12-06',id==='wrong-hour'?'2026-12-06T07:00:00.000Z':'2026-12-06T08:00:00.000Z',830)
      sample(id,'2026-12-06','2026-12-06T15:22:00.000Z',870)
      sample(id,'2026-12-07','2026-12-06T16:00:00.000Z',880)
      sample(id,'2026-12-07','2026-12-07T08:00:00.000Z',934)
    }
    sample('new','2026-12-07','2026-12-07T08:00:00.000Z',7,1)
    sample('unknown','2026-12-07','2026-12-07T08:00:00.000Z',50)
    sample('old-release','2026-12-06','2026-12-06T08:00:00.000Z',50)
    sample('old-release','2026-12-07','2026-12-07T08:00:00.000Z',100)
    sample('corrected','2026-12-07','2026-12-06T16:00:00.000Z',10)
    sample('corrected','2026-12-07','2026-12-07T07:00:00.000Z',90)
    sample('corrected','2026-12-07','2026-12-07T08:00:00.000Z',25)
    const a = createAnalytics(database,() => new Date('2026-12-07T09:00:00.000Z'))
    const today = a.byPlatform('bilibili-video','today')
    const game = today.games[0]
    const byVid = new Map(today.videos!.map(x => [x.bvid,x]))
    assert.equal(game.metrics.video_daily_views,115)
    assert.equal(game.counter?.comparison?.previous.metrics.video_daily_views,30)
    assert.equal(game.counter?.comparison?.current.metrics.video_daily_views,54)
    assert.equal(game.counter?.comparison?.counts.video_daily_views,1)
    assert.equal(game.counter?.comparison?.previous.metrics.video_daily_likes,0)
    assert.equal(byVid.get('new')?.metrics.video_daily_views,7)
    assert.equal(byVid.get('unknown')?.metrics.video_daily_views,null)
    assert.equal(byVid.get('old-release')?.metrics.video_daily_views,null)
    assert.equal(byVid.get('corrected')?.metrics.video_daily_views,null)
    assert.ok(!byVid.has('hidden'))
    assert.ok(!JSON.stringify(today).includes('video_total_views'))
    const detail = a.byGame('fog-diner','today')
    assert.equal(detail.trends.find(x => x.id==='bilibili-video')?.points[16].video_daily_views,115)
    assert.equal(detail.paired_today_hourly_trends?.[0].points[16].video_daily_views,54)
    assert.equal(a.byPlatform('bilibili-video','yesterday').games[0].metrics.video_daily_views,140)
  } finally { database.close() }
})

test('B站 Toy 按北京时间每日计算新增数，保留同小时对照、真实零值和缺样', () => {
  const database = openDatabase(':memory:', { seedDemo: false })
  try {
    database.exec(`
      INSERT INTO games (id, name, slug) VALUES
        ('toy-first', '游戏甲', 'toy-first'), ('toy-zero', '游戏乙', 'toy-zero'), ('toy-missing', '游戏丙', 'toy-missing');
      INSERT INTO platforms (id, name) VALUES ('bilibili-toy', 'B站 Toy');
      INSERT INTO game_platforms (id, game_id, platform_id) VALUES
        ('first-binding', 'toy-first', 'bilibili-toy'), ('zero-binding', 'toy-zero', 'bilibili-toy'),
        ('missing-binding', 'toy-missing', 'bilibili-toy');
      INSERT INTO daily_metrics (game_id, platform_id, stat_date, source, extra_metrics_json) VALUES
        ('toy-first', 'bilibili-toy', '2026-12-03', 'bilibili_public', '{"toy_total_plays":91}');
      INSERT INTO hourly_metrics (game_id, platform_id, hour_start, sampled_at, stat_date, extra_metrics_json) VALUES
        ('toy-first', 'bilibili-toy', '2026-12-03T16:00:00.000Z', '2026-12-03T16:12:00.000Z', '2026-12-04', '{"toy_total_plays":90}'),
        ('toy-first', 'bilibili-toy', '2026-12-04T04:00:00.000Z', '2026-12-04T04:12:00.000Z', '2026-12-04', '{"toy_total_plays":93}'),
        ('toy-first', 'bilibili-toy', '2026-12-04T15:00:00.000Z', '2026-12-04T15:12:00.000Z', '2026-12-04', '{"toy_total_plays":97}'),
        ('toy-first', 'bilibili-toy', '2026-12-04T16:00:00.000Z', '2026-12-04T16:12:00.000Z', '2026-12-05', '{"toy_total_plays":98,"toy_total_likes":5,"toy_total_favorites":1}'),
        ('toy-first', 'bilibili-toy', '2026-12-05T04:00:00.000Z', '2026-12-05T04:09:00.000Z', '2026-12-05', '{"toy_total_plays":100,"toy_total_likes":7,"toy_total_favorites":0}'),
        ('toy-first', 'bilibili-toy', '2026-12-05T06:00:00.000Z', '2026-12-05T06:02:00.000Z', '2026-12-05', '{"toy_total_plays":199}'),
        ('toy-zero', 'bilibili-toy', '2026-12-04T16:00:00.000Z', '2026-12-04T16:12:00.000Z', '2026-12-05', '{"toy_total_plays":21}'),
        ('toy-zero', 'bilibili-toy', '2026-12-05T04:00:00.000Z', '2026-12-05T04:09:00.000Z', '2026-12-05', '{"toy_total_plays":21}'),
        ('toy-missing', 'bilibili-toy', '2026-12-04T17:00:00.000Z', '2026-12-04T17:12:00.000Z', '2026-12-05', '{"toy_total_plays":8}'),
        ('toy-missing', 'bilibili-toy', '2026-12-05T04:00:00.000Z', '2026-12-05T04:09:00.000Z', '2026-12-05', '{"toy_total_plays":15}');
    `)
    const analytics = createAnalytics(database, () => new Date('2026-12-05T05:40:00.000Z'))
    const rank = analytics.byPlatform('bilibili-toy', '7d')
    assert.deepEqual(rank.games.map(game => [game.game_id, game.metrics.toy_daily_plays, game.toy_days]), [
      ['toy-first', 9, 2], ['toy-zero', 0, 1], ['toy-missing', null, 0],
    ])
    assert.equal(rank.games[0].metrics.toy_daily_likes, 2)
    assert.equal(rank.games[0].metrics.toy_daily_comments, null)
    assert.deepEqual(rank.trends[0].points.slice(-3).map(point => point.toy_daily_plays), [null, 7, 2])
    const current = analytics.byPlatform('bilibili-toy', 'today').games[0]
    assert.equal(current.metrics.toy_daily_plays, 2)
    assert.equal(current.toy_today?.baseline_at, '2026-12-04T16:12:00.000Z')
    assert.equal(current.toy_yesterday_same_hour?.metrics.toy_daily_plays, 3)
    assert.equal(current.toy_yesterday_same_hour?.sampled_at, '2026-12-04T04:12:00.000Z')
    assert.equal(analytics.byPlatform('bilibili-toy', 'yesterday').games[0].metrics.toy_daily_plays, 7)
    assert.equal(analytics.byPlatform('bilibili-toy', 'day-before-yesterday').games[0].metrics.toy_daily_plays, null)
    const game = analytics.byGame('toy-first', '7d')
    assert.equal(game.platforms[0].metrics.toy_daily_plays, 9)
    assert.equal(game.platforms[0].metrics.toy_daily_favorites, null)
    assert.deepEqual(game.trends[0].points.slice(-3).map(point => point.toy_daily_plays), [null, 7, 2])
    const today = analytics.byGame('toy-first', 'today')
    assert.equal(today.platforms[0].metrics.toy_daily_plays, 2)
    assert.equal(today.trends[0].points[0].toy_daily_plays, null)
    assert.equal(today.trends[0].points[12].toy_daily_plays, 2)
    assert.equal(today.trends[0].points[13].toy_daily_plays, undefined)
    assert.equal(today.yesterday_hourly_trends?.[0].points[12].toy_daily_plays, 3)
    assert.equal(today.yesterday_hourly_trends?.[0].points[12].sampled_at, '2026-12-04T04:12:00.000Z')
    assert.equal(Object.hasOwn(current.metrics, 'toy_total_plays'), false)
    assert.equal(analytics.overview('today').metrics.dau, null)
    assert.equal(analytics.byPlatform('all', 'today').games[0].metrics.toy_daily_plays, undefined)
  } finally { database.close() }
})

test('Playgama 以 UTC 切换今日与昨日，累计区间会话和每日去重玩家', () => {
  db.exec(`
    INSERT INTO platforms (id, name, currency) VALUES ('playgama-sandbox', 'Playgama 沙盒', 'USD');
    INSERT INTO game_platforms (id, game_id, platform_id) VALUES
      ('pg-fog', 'fog-diner', 'playgama-sandbox'), ('pg-star', 'star-courier', 'playgama-sandbox'),
      ('pg-paper', 'paper-expedition', 'playgama-sandbox');
  `)
  const snapshot = db.prepare(`
    INSERT INTO daily_metrics (game_id, platform_id, stat_date, source, extra_metrics_json)
    VALUES (?, 'playgama-sandbox', ?, 'playgama_sandbox', ?)
  `)
  const counts = (sessions: number, users: number) => JSON.stringify({
    sandbox_30s_sessions_utc: sessions, sandbox_30s_users_utc: users,
  })
  snapshot.run('fog-diner', '2026-11-30', counts(5, 4))
  snapshot.run('fog-diner', '2026-12-01', counts(9, 8))
  snapshot.run('fog-diner', '2026-12-02', counts(7, 6))
  snapshot.run('fog-diner', '2026-12-03', counts(20, 15))
  snapshot.run('star-courier', '2026-12-02', counts(0, 0))

  const clock = () => new Date('2026-12-02T21:15:00.000Z')
  const analytics = createAnalytics(db, clock)
  const today = analytics.byPlatform('playgama-sandbox', 'today')
  assert.equal(today.end_date, '2026-12-02')
  assert.equal(today.games[0].metrics.sandbox_30s_sessions_utc, 7)
  assert.equal(today.trends[0].points[0].is_partial, true)
  assert.equal(analytics.byPlatform('taptap', 'today').end_date, '2026-12-03')
  const yesterday = analytics.byPlatform('playgama-sandbox', 'yesterday')
  assert.equal(yesterday.end_date, '2026-12-01')
  assert.equal(yesterday.games[0].metrics.sandbox_30s_users_utc, 8)
  const earlier = analytics.byPlatform('playgama-sandbox', 'day-before-yesterday')
  assert.deepEqual(earlier.dates, ['2026-11-30'])
  assert.equal(earlier.games[0].metrics.sandbox_30s_sessions_utc, 5)
  assert.equal(earlier.games[0].metrics.sandbox_30s_users_utc, 4)
  assert.deepEqual(analytics.byPlatform('taptap', 'day-before-yesterday').dates, ['2026-12-01'])
  const week = analytics.byPlatform('playgama-sandbox', '7d')
  assert.deepEqual(week.games.map(game => [game.game_id, game.metrics.sandbox_30s_sessions_utc]), [
    ['fog-diner', 21], ['star-courier', 0], ['paper-expedition', null],
  ])
  assert.equal(week.games[0].metrics.sandbox_30s_users_utc, 18)
  assert.equal(week.games[0].metrics.dau, null)
  assert.deepEqual(week.trends[0].points.map(point => point.sandbox_30s_sessions_utc), [null, null, null, null, 5, 9, 7])
})

test('233 商业化使用报表日期，合计收益但不拼接跨日期的 eCPM 和时长', () => {
  const database = openDatabase(':memory:')
  try {
    database.exec(`
      INSERT INTO platforms (id, name, currency) VALUES ('233', '233乐园', 'CNY');
      INSERT INTO game_platforms (id, game_id, platform_id) VALUES ('ark-one', 'fog-diner', '233');
      INSERT INTO daily_metrics (game_id,platform_id,stat_date,is_final,dau,revenue,revenue_cny,currency,source,extra_metrics_json) VALUES
        ('fog-diner','233','2026-12-06',1,2,0,0,'CNY','ark_233_commerce','{"ark_ad_revenue":0,"ark_ecpm":0}'),
        ('fog-diner','233','2026-12-07',1,7,0.28,0.28,'CNY','ark_233_commerce','{"ark_ad_revenue":0.28,"ark_ecpm":25.46,"ark_avg_duration_raw":15.62}');
    `)
    const analytics = createAnalytics(database, () => new Date('2026-12-08T11:15:00Z'))
    const today = analytics.byPlatform('233','today')
    assert.equal(today.games[0].metrics.dau, null)
    const yesterday = analytics.byPlatform('233','yesterday').games[0].metrics
    assert.equal(yesterday.dau, 7)
    assert.equal(yesterday.revenue_cny, 0.28)
    assert.equal(yesterday.ark_ecpm, 25.46)
    assert.equal(yesterday.ark_avg_duration_raw, 15.62)
    assert.equal(analytics.byPlatform('233','day-before-yesterday').games[0].metrics.ark_ad_revenue, 0)
    const week = analytics.byPlatform('233','7d').games[0].metrics
    assert.equal(week.dau, 9)
    assert.equal(week.ark_ad_revenue, 0.28)
    assert.equal(week.ark_ecpm, null)
    assert.equal(week.ark_avg_duration_raw, null)
  } finally { database.close() }
})
