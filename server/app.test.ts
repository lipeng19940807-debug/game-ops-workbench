import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import type { Binding, Dashboard, Game, Goal, Metric, Platform, Task, Version } from '../shared/model.js'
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

test('建表、种子规模和重启持久化', async () => {
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()
  assert.deepEqual(tables.map(r => r.name), ['bilibili_video_samples', 'bilibili_videos', 'daily_metrics', 'game_platforms', 'game_versions', 'games', 'goals', 'hourly_metrics', 'platform_kpi_rules', 'platforms', 'sync_logs', 'tap_mini_conversion_samples', 'tap_position_samples', 'tapdb_account_daily', 'tapdb_account_hourly', 'tasks'])
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM hourly_metrics').get()?.count, 0)
  assert.equal(db.prepare('PRAGMA foreign_keys').get()?.foreign_keys, 1)
  assert.deepEqual(await request('/health'), { status: 'ok' })
  const platforms = await request<Platform[]>('/platforms')
  assert.deepEqual(platforms.map(p => p.id), ['taptap', 'wechat', 'xiaohongshu', 'steam'])
  assert.ok(platforms.every(p => p.kpi_rules.length >= 2 && p.kpi_rules.length <= 3))

  const games = await request<Game[]>('/games')
  assert.equal(games.length, 4)
  assert.deepEqual(new Set(games.map(g => g.status)), new Set(['operating', 'developing', 'maintenance']))
  for (const game of games) {
    const versions = await request<Version[]>('/games/' + game.id + '/versions')
    const tasks = await request<Task[]>('/tasks?game_id=' + game.id)
    assert.ok(game.platforms.length >= 2 && game.platforms.length <= 4)
    assert.ok(versions.length >= 2 && versions.length <= 3)
    assert.ok(tasks.length >= 3 && tasks.length <= 4)
    assert.equal(game.open_task_count, tasks.filter(t => t.status !== 'done').length)
    assert.equal(game.latest_version, versions[0].version_code)
    const metrics = await request<Metric[]>('/games/' + game.id + '/metrics')
    assert.equal(metrics.length, game.platforms.length * 7)
    assert.equal(new Set(metrics.map(metric => metric.stat_date)).size, 7)
    assert.ok(metrics.every(m => m.stat_date === calendarDate() ? m.is_final === 0 && m.estimated_dau! > m.dau! : m.is_final === 1))
  }
  const dashboard = await request<Dashboard>('/dashboard')
  assert.equal(dashboard.game_count, 4)
  assert.ok(dashboard.impressions > 0)
  assert.ok(dashboard.estimated_dau > dashboard.dau)
  assert.ok(dashboard.focus_tasks.every(t => t.status !== 'done' && (t.priority === 'high' || t.due_date! <= dashboard.today)))

  const directory = mkdtempSync(join(tmpdir(), 'workbench-test-'))
  try {
    const path = join(directory, 'workbench.db')
    const first = openDatabase(path)
    first.exec('DELETE FROM games')
    first.exec('DROP TABLE goals') // Simulate an existing v3 database before the additive table is introduced.
    first.close()
    const reopened = openDatabase(path)
    try {
      assert.equal(reopened.prepare('SELECT COUNT(*) AS total FROM games').get()?.total, 0)
      assert.equal(reopened.prepare('SELECT COUNT(*) AS total FROM goals').get()?.total, 0)
      assert.equal(reopened.prepare('PRAGMA user_version').get()?.user_version, 3)
      reopened.prepare('INSERT INTO goals (id,title,platform,week_start,target_count) VALUES (?,?,?,?,?)')
        .run('bili-test', '粉丝突破 100', 'B站', '2026-12-07', 101)
    }
    finally { reopened.close() }
    const persisted = openDatabase(path)
    try {
      const goal = persisted.prepare('SELECT target_count,current_count FROM goals WHERE id = ?').get('bili-test')
      assert.equal(goal?.target_count, 101)
      assert.equal(goal?.current_count, null)
    } finally { persisted.close() }
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

test('游戏 CRUD、筛选和输入校验', async () => {
  await request('/games', 400, 'POST', { name: '缺少标识' })
  const game = await request<Game>('/games', 201, 'POST', { name: '测试列车', slug: 'qa-train', status: 'developing' })
  const path = '/games/' + game.id
  assert.equal((await request<Game>(path)).name, '测试列车')
  await request('/games', 409, 'POST', { name: '重复标识', slug: game.slug })
  const updated = await request<Game>(path, 200, 'PATCH', { status: 'maintenance', current_version: 'v1.0.0', description: '沙盒%' })
  assert.equal(updated.slug, game.slug)
  assert.equal(updated.latest_version, 'v1.0.0')
  assert.deepEqual((await request<Game[]>('/games?status=maintenance&q=' + encodeURIComponent('沙盒%'))).map(g => g.id), [game.id])
  assert.equal((await request<Game[]>('/games?q=%25')).length, 1)
  assert.equal((await request<Game[]>('/games?status=operating&q=qa-train')).length, 0)
  await request('/games?status=invalid', 400)
  await request(path, 204, 'DELETE')
  await request(path, 404)
  await request(path, 404, 'DELETE')
})

test('新增、更新、查询和解除平台绑定', async () => {
  const game = await request<Game>('/games', 201, 'POST', { name: '测试平台', slug: 'qa-platform' })
  const path = '/games/' + game.id + '/platforms/steam'
  const binding = await request<Binding>(path, 200, 'PUT', {
    platform_app_id: '1234', live_version: 'v0.9', review_status: 'reviewing', store_url: 'https://store.example/game',
  })
  assert.equal(binding.platform_name, 'Steam')
  assert.equal(binding.platform_app_id, '1234')
  const updated = await request<Binding>(path, 200, 'PUT', { review_status: 'live', live_version: 'v1.0' })
  assert.equal(updated.store_url, binding.store_url)
  assert.equal(updated.review_status, 'live')
  assert.equal(updated.live_version, 'v1.0')
  await request(path, 400, 'PUT', { store_url: 'javascript:alert(1)' })
  assert.deepEqual((await request<Game[]>('/games?platform_id=steam&q=qa-platform')).map(g => g.id), [game.id])
  await request(path, 204, 'DELETE')
  assert.equal((await request<Game[]>('/games?platform_id=steam&q=qa-platform')).length, 0)
  await request(path, 404, 'DELETE')
  await request('/games/' + game.id, 204, 'DELETE')
})

test('版本 CRUD、重复版本和任务关联解除', async () => {
  const game = await request<Game>('/games', 201, 'POST', { name: '测试版本', slug: 'qa-version' })
  const path = '/games/' + game.id + '/versions'
  const version = await request<Version>(path, 201, 'POST', { version_code: 'v2', changelog: '## 体验改进\n- 首次启动优化' })
  assert.equal(version.status, 'planned')
  assert.match(version.changelog!, /首次启动优化/)
  assert.equal((await request<Version[]>(path))[0].id, version.id)
  await request(path, 409, 'POST', { version_code: 'v2' })
  await request(path, 400, 'POST', { version_code: 'v3', planned_date: '2026-02-30' })
  const updated = await request<Version>('/versions/' + version.id, 200, 'PATCH', { status: 'released', released_date: '2026-12-01' })
  assert.equal(updated.status, 'released')
  const task = await request<Task>('/tasks', 201, 'POST', { title: '验收版本', game_id: game.id, version_id: version.id })
  await request('/versions/' + version.id, 204, 'DELETE')
  assert.deepEqual(await request<Version[]>(path), [])
  assert.equal((await request<Task[]>('/tasks?game_id=' + game.id)).find(t => t.id === task.id)?.version_id, null)
  await request('/games/' + game.id, 204, 'DELETE')
  assert.deepEqual(await request<Task[]>('/tasks?game_id=' + game.id), [])
  await request(path, 404)
})

test('待办 CRUD、跨游戏关联校验、完成与重新打开', async () => {
  const game = await request<Game>('/games', 201, 'POST', { name: '测试待办', slug: 'qa-task' })
  const task = await request<Task>('/tasks', 201, 'POST', { game_id: game.id, title: '发布验收', priority: 'high', platform_id: 'taptap' })
  const path = '/tasks/' + task.id
  assert.equal(task.game_name, game.name)
  assert.equal(task.platform_name, 'TapTap')
  assert.equal(task.status, 'todo')
  assert.equal(task.completed_at, null)
  assert.deepEqual((await request<Task[]>('/tasks?game_id=' + game.id + '&priority=high&status=todo')).map(t => t.id), [task.id])
  await request(path, 400, 'PATCH', { version_id: 'fog-diner-current' })
  const completed = await request<Task>(path, 200, 'PATCH', { status: 'done' })
  assert.ok(completed.completed_at)
  assert.equal((await request<Game>('/games/' + game.id)).open_task_count, 0)
  const reopened = await request<Task>(path, 200, 'PATCH', { status: 'doing', game_id: null })
  assert.equal(reopened.completed_at, null)
  assert.equal(reopened.game_name, null)
  assert.equal(reopened.status, 'doing')
  await request(path, 204, 'DELETE')
  await request(path, 404, 'PATCH', { status: 'todo' })
  await request('/games/' + game.id, 204, 'DELETE')
})

test('周目标保留空值与零、按周排序并校验指标与周起点', async () => {
  assert.deepEqual(await request<Goal[]>('/goals'), [])
  const planned = { title: '粉丝突破 100', platform: 'B站', week_start: '2026-12-07', target_count: 101, current_count: null }
  for (const invalid of [
    { week_start: '2026-12-08' }, { week_start: '2026-02-30' }, { target_count: 0 },
    { target_count: 101.5 }, { target_count: Number.MAX_SAFE_INTEGER + 1 }, { current_count: -1 },
    { current_count: '100' }, { current_count: undefined }, { title: '  ' },
  ]) await request('/goals', 400, 'POST', { ...planned, ...invalid })
  const created = await request<Goal>('/goals', 201, 'POST', planned)
  assert.deepEqual(created, { ...planned, id: created.id, updated_at: created.updated_at })
  assert.equal(new Date(created.updated_at).toISOString(), created.updated_at)
  const earlier = await request<Goal>('/goals', 201, 'POST', { ...planned, week_start: '2026-11-30', current_count: 0 })
  assert.equal(earlier.current_count, 0)
  assert.deepEqual(await request<Goal[]>('/goals'), [created, earlier])

  const path = '/goals/' + created.id
  const updated = await request<Goal>(path, 200, 'PUT', { ...planned, current_count: 100 })
  assert.equal(updated.target_count - updated.current_count!, 1)
  await request(path, 400, 'PUT', { ...planned, current_count: -1 })
  assert.equal((await request<Goal[]>('/goals'))[0].current_count, 100)
  assert.equal((await request<Goal>(path, 200, 'PUT', planned)).current_count, null)
  assert.equal(db.prepare('SELECT current_count FROM goals WHERE id = ?').get(created.id)?.current_count, null)
  await request(path, 204, 'DELETE')
  await request(path, 404, 'PUT', planned)
  await request(path, 404, 'DELETE')
  assert.deepEqual(await request<Goal[]>('/goals'), [earlier])
  await request('/goals/' + earlier.id, 204, 'DELETE')
})
