import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { AddressInfo } from 'node:net'
import { test, type TestContext } from 'node:test'
import type { CsvPreview, MetricWriteResult, SyncJob } from '../shared/model.js'
import { createApp } from './app.js'
import { calendarDate, openDatabase } from './db.js'
import type { SyncOptions } from './sync.js'

async function start(t: TestContext, options: SyncOptions = {}) {
  const db = openDatabase(':memory:')
  const app = createApp(db, undefined, options).listen(0, '127.0.0.1')
  await once(app, 'listening')
  const url = 'http://127.0.0.1:' + (app.address() as AddressInfo).port + '/api'
  t.after(async () => {
    await new Promise<void>((resolve, reject) => app.close(error => error ? reject(error) : resolve()))
    db.close()
  })
  async function request<T>(path: string, data?: unknown, expected = 200): Promise<T> {
    const response = await fetch(url + path, data === undefined ? undefined : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    })
    const result = await response.json()
    assert.equal(response.status, expected, JSON.stringify(result))
    return result as T
  }
  async function finish(jobId: string) {
    for (let i = 0; i < 150; i++) {
      const job = await request<SyncJob>('/sync/status/' + jobId)
      if (job.status !== 'running') return job
      await delay(20)
    }
    assert.fail('同步任务超时')
  }
  return { db, request, finish }
}

test('Phase 3 入库幂等覆盖、币种折算、行级校验与预计日活定稿', async t => {
  const originalRates = process.env.METRICS_FX_RATES
  process.env.METRICS_FX_RATES = '{"EUR": 8}'
  t.after(() => {
    if (originalRates === undefined) delete process.env.METRICS_FX_RATES
    else process.env.METRICS_FX_RATES = originalRates
  })
  const { db, request } = await start(t)
  const game = db.prepare('SELECT id, slug FROM games LIMIT 1').get()!
  const date = calendarDate()
  const base = { game_slug: game.slug, platform_id: 'taptap', stat_date: date, is_final: false }
  const result = await request<MetricWriteResult>('/metrics/ingest', { records: [
    { ...base, dau: 110, revenue: 12.5, currency: 'USD' },
    { ...base, platform_id: 'wechat', revenue: 22, currency: 'CNY' },
    { ...base, platform_id: 'steam', revenue: 12, currency: 'EUR', revenue_cny: 95 },
    { ...base, game_slug: 'missing' },
    { ...base, revenue: 10, currency: 'CAD' },
    { ...base, platform_id: 'xiaohongshu', revenue: 10, currency: 'EUR' },
  ] })
  assert.equal(result.ingested, 4)
  assert.deepEqual(result.errors.map(row => row.index), [3, 4])
  const lookup = db.prepare('SELECT * FROM daily_metrics WHERE game_id = ? AND platform_id = ? AND stat_date = ?')
  const first = lookup.get(game.id, 'taptap', date)!
  assert.equal(first.revenue_cny, 90)
  assert.equal(first.currency, 'USD')
  assert.ok(Number(first.estimated_dau) >= 110 && Number(first.estimated_dau) <= 440)
  assert.equal(lookup.get(game.id, 'wechat', date)?.revenue_cny, 22)
  assert.equal(lookup.get(game.id, 'steam', date)?.revenue_cny, 95)
  assert.equal(lookup.get(game.id, 'xiaohongshu', date)?.revenue_cny, 80)
  await request('/metrics/ingest', { records: [{ ...base, game_slug: undefined, game_id: game.id, dau: 150, estimated_dau: 165 }] })
  assert.equal(lookup.get(game.id, 'taptap', date)?.estimated_dau, 165)
  db.prepare("INSERT INTO sync_logs (id, trigger_type, status) VALUES ('external-job', 'scheduled', 'running')").run()
  await request('/metrics/ingest', { sync_job_id: 'external-job', records: [{ ...base, is_final: true, dau: 180, estimated_dau: 192 }] })
  const external = await request<SyncJob>('/sync/status/external-job')
  assert.match(external.message!, /本批写入 1 条/)
  const final = lookup.get(game.id, 'taptap', date)!
  assert.equal(final.id, first.id)
  assert.equal(final.dau, 180)
  assert.equal(final.estimated_dau, null)
  assert.equal(final.is_final, 1)
})

test('Phase 3 参考采集器逐平台回调，Cookie 失败与其他平台隔离', async t => {
  const { db, request, finish } = await start(t, { command: '', referenceFailures: ['wechat'] })
  const { job_id } = await request<{ job_id: string }>('/sync/trigger', { platform_id: 'all' }, 202)
  const initial = db.prepare('SELECT status FROM sync_logs WHERE id = ?').get(job_id)
  assert.equal(initial?.status, 'running')
  const job = await finish(job_id)
  assert.equal(job.status, 'partial_failed')
  assert.equal(job.mode, 'reference')
  assert.deepEqual(job.progress, { total: 4, completed: 4 })
  assert.match(job.platforms.find(platform => platform.platform_id === 'wechat')!.errors[0], /Cookie/)
  assert.ok(job.platforms.find(platform => platform.platform_id === 'steam')!.ingested > 0)
  assert.deepEqual(await request('/sync/logs?limit=1'), [job])
  const steamGame = db.prepare("SELECT game_id FROM game_platforms WHERE platform_id = 'steam' LIMIT 1").get()!
  await request('/metrics/manual', {
    game_id: steamGame.game_id, platform_id: 'steam', stat_date: calendarDate(), dau: 4321,
  })
  await request('/sync/status/missing', undefined, 404)
  const { job_id: single } = await request<{ job_id: string }>('/sync/trigger', { platform_id: 'steam' }, 202)
  const steam = await finish(single)
  assert.equal(steam.status, 'success')
  assert.deepEqual(steam.platforms.map(platform => platform.platform_id), ['steam'])
  assert.equal(steam.platforms[0].skipped, 1)
  const preserved = db.prepare("SELECT dau, source FROM daily_metrics WHERE platform_id = 'steam' AND game_id = ? AND stat_date = ?")
    .get(steamGame.game_id, calendarDate())
  assert.equal(preserved?.dau, 4321)
  assert.equal(preserved?.source, 'manual')
})

test('Phase 3 外部命令收到任务范围并回调入库', async t => {
  const command = `node -e 'const { INGEST_URL, SYNC_JOB_ID, SYNC_PLATFORM_ID, SYNC_GAME_ID } = process.env;
    fetch(INGEST_URL, {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({
      sync_job_id:SYNC_JOB_ID,records:[{platform_id:SYNC_PLATFORM_ID,game_id:SYNC_GAME_ID,stat_date:"2025-01-01",dau:987}]
    })}).then(async response => { if (!response.ok || (await response.json()).ingested !== 1) process.exitCode=1 })'`
  const { db, request, finish } = await start(t, { command })
  const game = db.prepare("SELECT game_id FROM game_platforms WHERE platform_id = 'taptap' LIMIT 1").get()!
  const { job_id } = await request<{ job_id: string }>('/sync/trigger',
    { platform_id: 'taptap', game_id: game.game_id, trigger_type: 'scheduled' }, 202)
  const job = await finish(job_id)
  assert.equal(job.status, 'success')
  assert.equal(job.trigger_type, 'scheduled')
  assert.equal(job.platforms[0].ingested, 1)
  assert.equal(db.prepare("SELECT dau FROM daily_metrics WHERE game_id = ? AND stat_date = '2025-01-01'").get(game.game_id)?.dau, 987)
})

test('Phase 3 手工补录、编辑与 CSV 预览、导入并报告错误行', async t => {
  const { db, request } = await start(t)
  const game = db.prepare('SELECT id, slug FROM games LIMIT 1').get()!
  const base = { game_id: game.id, platform_id: 'taptap', stat_date: '2025-01-10' }
  await request('/metrics/manual', { ...base, dau: 74, impressions: 500, d1_retention: 30,
    estimated_dau: 90, is_final: false, rating: 8.7, avg_playtime_sec: 333, revenue: 100,
    extra_metrics: { click_rate: 5.2 }, source: 'fake' })
  await request('/metrics/manual', { ...base, dau: 88 })
  const read = db.prepare('SELECT * FROM daily_metrics WHERE game_id = ? AND platform_id = ? AND stat_date = ?')
  const lookup = new URLSearchParams({ ...base, game_id: String(game.id) })
  const { record } = await request<{ record: { dau: number; impressions: number; extra_metrics: object; source: string } }>('/metrics/manual?' + lookup)
  assert.equal(record.dau, 88)
  assert.equal(record.impressions, 500)
  assert.deepEqual(record.extra_metrics, { click_rate: 5.2 })
  assert.equal(record.source, 'manual')

  const csv = [
    '\uFEFFgame_slug,platform_id,stat_date,dau,currency,revenue,extra_metrics',
    `${game.slug},taptap,2025-01-11,89,USD,2,"{""click_rate"": 6,""note"": ""a,b""}"`,
    `${game.slug},missing,2025-01-12,80,CNY,2,`,
    `${game.slug},taptap,2025-02-30,80,CNY,2,`,
    `${game.slug},steam,2025-01-11,0,CNY,0,`,
  ].join('\r\n')
  const preview = await request<CsvPreview>('/metrics/import-csv', { csv, preview: true })
  assert.equal(preview.ingested, 0)
  assert.equal(preview.valid, 2)
  assert.deepEqual(preview.errors.map(error => error.row), [3, 4])
  assert.equal(read.get(game.id, 'taptap', '2025-01-11'), undefined)
  const imported = await request<CsvPreview>('/metrics/import-csv', { csv })
  assert.equal(imported.ingested, 2)
  assert.deepEqual(imported.errors, preview.errors)
  assert.equal(read.get(game.id, 'taptap', '2025-01-11')?.source, 'csv')
  assert.equal(read.get(game.id, 'taptap', '2025-01-11')?.revenue_cny, 14.4)
  assert.equal(read.get(game.id, 'steam', '2025-01-11')?.dau, 0)
})


test('Phase 3 从 Phase 2 表结构迁移并保留历史快照和日志', t => {
  const directory = mkdtempSync(join(tmpdir(), 'workbench-phase3-'))
  const path = join(directory, 'workbench.db')
  const previous = openDatabase(path)
  const count = previous.prepare('SELECT COUNT(*) AS total FROM daily_metrics').get()?.total
  previous.exec(`
    ALTER TABLE daily_metrics DROP COLUMN currency;
    ALTER TABLE sync_logs DROP COLUMN game_id;
    ALTER TABLE sync_logs DROP COLUMN mode;
    ALTER TABLE sync_logs DROP COLUMN platform_results_json;
    INSERT INTO sync_logs (id, trigger_type, status, message) VALUES ('phase2', 'manual', 'success', '旧任务');
    PRAGMA user_version = 1;
  `)
  previous.close()
  const migrated = openDatabase(path)
  t.after(() => { migrated.close(); rmSync(directory, { recursive: true, force: true }) })
  assert.equal(migrated.prepare('PRAGMA user_version').get()?.user_version, 3)
  assert.equal(migrated.prepare('SELECT COUNT(*) AS total FROM daily_metrics').get()?.total, count)
  assert.equal(migrated.prepare("SELECT message, mode FROM sync_logs WHERE id = 'phase2'").get()?.message, '旧任务')
  assert.equal(migrated.prepare("SELECT currency FROM daily_metrics LIMIT 1").get()?.currency, null)
})
