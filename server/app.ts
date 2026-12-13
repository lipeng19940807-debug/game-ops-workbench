import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import express from 'express'
import type { ErrorRequestHandler } from 'express'
import { z } from 'zod'
import {
  analyticsRanges, gameAnalyticsRanges, gameStates, platformAnalyticsRanges, priorities, reviewStates, ruleOperators, taskStates, versionStates,
} from '../shared/model.js'
import { createAnalytics } from './analytics.js'
import { calendarDate } from './db.js'
import { createMetricsRouter } from './metrics.js'
import { createSync, type SyncOptions } from './sync.js'
import { reportedDailyMetrics } from './tapdb-dau.js'
import { createTapPositionReader, groupTapPositionView, isTapPositionApp } from './tap-position.js'
import { legacyTapPositionView, projectTapPosition, type PositionProjectionRow } from './tap-position-projection.js'
import { createTapMiniConversionReader } from './tap-mini-conversion.js'

class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

const name = z.string().trim().min(1, '请填写必填项').max(120)
const optionalText = z.string().trim().max(12_000).nullable().optional()
const optionalDate = z.iso.date().nullable().optional()
const optionalId = z.string().trim().min(1).max(128).nullable().optional()
const optionalUrl = z.url({ protocol: /^https?$/ }).nullable().optional()
const gameInput = z.object({
  name, slug: z.string().trim().min(1).max(120).regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/, '标识需使用字母、数字、短横线或下划线'),
  status: z.enum(gameStatesKeys()), current_version: optionalText, description: optionalText,
})
function gameStatesKeys() { return Object.keys(gameStates) as (keyof typeof gameStates)[] }

const bindingInput = z.object({
  platform_app_id: optionalText, live_version: optionalText,
  review_status: z.enum(Object.keys(reviewStates) as (keyof typeof reviewStates)[]),
  store_url: optionalUrl,
})
const versionInput = z.object({
  version_code: name, title: optionalText, status: z.enum(Object.keys(versionStates) as (keyof typeof versionStates)[]),
  changelog: optionalText, planned_date: optionalDate, released_date: optionalDate,
})
const taskInput = z.object({
  title: name, notes: optionalText, game_id: optionalId, version_id: optionalId, platform_id: optionalId,
  priority: z.enum(Object.keys(priorities) as (keyof typeof priorities)[]),
  status: z.enum(Object.keys(taskStates) as (keyof typeof taskStates)[]), due_date: optionalDate,
})
const goalInput = z.object({
  title: name,
  platform: name,
  week_start: z.iso.date().refine(date => new Date(date + 'T00:00:00Z').getUTCDay() === 1, '请选择周一'),
  target_count: z.int().positive(),
  current_count: z.int().nonnegative().nullable(),
})

const gameQuery = z.object({ status: gameInput.shape.status.optional(), platform_id: z.string().optional(), q: z.string().trim().max(120).optional() })
const platformIdInput = z.string().trim().max(64).regex(/^[a-z0-9][a-z0-9_-]*$/).refine(value => value !== 'all')
const platformInput = z.object({
  name, region: z.enum(['CN', 'GLOBAL']),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/),
  enabled: z.union([z.boolean(), z.literal(0), z.literal(1)]).transform(Number),
})
const ruleInput = z.object({
  metric_key: z.string().trim().min(1).max(120), metric_label: name, unit: optionalText,
  operator: z.enum(ruleOperators), target_value: z.number(), warning_value: z.number().nullable().optional(),
  description: optionalText,
})
const overviewQuery = z.object({ range: z.enum(analyticsRanges).default('today') })
const platformQuery = z.object({ platform_id: z.union([z.literal('all'), platformIdInput]).default('all'),
  range: z.enum(platformAnalyticsRanges).default('7d') })
const gameAnalyticsQuery = z.object({ game_id: z.string().trim().min(1).max(128), range: z.enum(gameAnalyticsRanges).default('7d') })

function validateRule(rule: { operator: unknown; target_value: unknown; warning_value?: unknown }) {
  if (typeof rule.warning_value !== 'number' || typeof rule.target_value !== 'number') return
  const lowerIsBetter = rule.operator === '<=' || rule.operator === '<'
  if (lowerIsBetter ? rule.warning_value < rule.target_value : rule.warning_value > rule.target_value) {
    throw new HttpError(400, '预警线必须位于达标线未达标的一侧')
  }
}

const taskQuery = taskInput.pick({ game_id: true, status: true, priority: true }).partial()
const versionSort = 'COALESCE(released_date, planned_date, DATE(created_at)) DESC, rowid DESC'
const taskSelect = `
  SELECT t.*, g.name AS game_name, p.name AS platform_name, v.version_code
  FROM tasks t LEFT JOIN games g ON g.id = t.game_id
  LEFT JOIN platforms p ON p.id = t.platform_id LEFT JOIN game_versions v ON v.id = t.version_id
`
const taskSort = `CASE t.priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END,
  t.due_date IS NULL, t.due_date, t.created_at DESC, t.rowid DESC`

export function createApp(db: DatabaseSync, clientDir?: string, syncOptions?: SyncOptions) {
  const app = express()
  app.disable('x-powered-by')
  app.use(express.json({ limit: '128kb' }))
  const sync = createSync(db, syncOptions)
  const tapPosition = createTapPositionReader(db)
  const miniConversion = createTapMiniConversionReader(db)
  app.use('/api/metrics', createMetricsRouter(db, sync))
  app.use('/api/sync', sync.router)

  function requireRow(table: 'games' | 'platforms' | 'platform_kpi_rules' | 'game_versions' | 'tasks' | 'goals', id: string) {
    const row = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id)
    if (!row) throw new HttpError(404, '记录不存在')
    return row
  }

  function insert(table: 'games' | 'game_versions' | 'tasks' | 'platform_kpi_rules' | 'goals', data: Record<string, SQLInputValue>) {
    const row = { ...data, id: randomUUID() }
    const keys = Object.keys(row)
    db.prepare(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...Object.values(row))
    return row.id
  }

  function patch(table: 'games' | 'game_versions' | 'tasks' | 'platforms' | 'platform_kpi_rules' | 'goals', id: string, data: Record<string, SQLInputValue>) {
    const entries = Object.entries(data)
    if (!entries.length) return
    const changes = entries.map(([key]) => `${key} = ?`)
    if (table === 'games') changes.push('updated_at = CURRENT_TIMESTAMP')
    db.prepare(`UPDATE ${table} SET ${changes.join(', ')} WHERE id = ?`).run(...entries.map(([, value]) => value), id)
  }

  function deleteRow(table: 'games' | 'game_versions' | 'tasks' | 'platform_kpi_rules' | 'goals', id: string) {
    if (!db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id).changes) throw new HttpError(404, '记录不存在')
  }

  const bindings = db.prepare(`
    SELECT gp.*, p.name AS platform_name FROM game_platforms gp JOIN platforms p ON p.id = gp.platform_id
    WHERE gp.game_id = ? ORDER BY p.rowid
  `)
  const gameSelect = `
    SELECT g.*, COALESCE((SELECT version_code FROM game_versions WHERE game_id = g.id ORDER BY ${versionSort} LIMIT 1),
      g.current_version) AS latest_version,
      (SELECT COUNT(*) FROM tasks t WHERE t.game_id = g.id AND t.status <> 'done') AS open_task_count
    FROM games g
  `
  function getGame(id: string) {
    const row = db.prepare(gameSelect + ' WHERE g.id = ?').get(id)
    if (!row) throw new HttpError(404, '游戏不存在')
    return { ...row, platforms: bindings.all(id) }
  }

  function getTask(id: string) {
    return db.prepare(taskSelect + ' WHERE t.id = ?').get(id)
  }

  function validateTaskLinks(gameId: SQLInputValue | undefined, versionId: SQLInputValue | undefined, platformId: SQLInputValue | undefined) {
    if (typeof gameId === 'string') requireRow('games', gameId)
    if (typeof platformId === 'string') requireRow('platforms', platformId)
    if (typeof versionId === 'string' && requireRow('game_versions', versionId).game_id !== gameId) {
      throw new HttpError(400, '关联版本必须属于所选游戏')
    }
  }

  app.get('/api/health', (_req, res) => {
    db.prepare('SELECT 1').get()
    res.json({ status: 'ok' })
  })

  app.get('/api/dashboard', (_req, res) => {
    const today = calendarDate()
    const games = db.prepare(`
      SELECT COUNT(*) AS game_count, COUNT(*) FILTER (WHERE status = 'operating') AS operating_count FROM games
    `).get()
    const tasks = db.prepare("SELECT COUNT(*) AS doing_count FROM tasks WHERE status = 'doing'").get()
    const metrics = db.prepare(`
      SELECT COUNT(*) > 0 AS has_metrics, COALESCE(SUM(impressions), 0) AS impressions, COALESCE(SUM(dau), 0) AS dau,
        COALESCE(SUM(CASE WHEN is_final = 0 THEN COALESCE(estimated_dau, dau) ELSE dau END), 0) AS estimated_dau,
        COALESCE(SUM(revenue_cny), 0) AS revenue_cny, AVG(d1_retention) AS d1_retention
      FROM ${reportedDailyMetrics(db)} WHERE stat_date = ?
    `).get(today)
    const focus = db.prepare(taskSelect + ` WHERE t.status <> 'done' AND (t.due_date <= ? OR t.priority = 'high')
      ORDER BY t.due_date IS NULL OR t.due_date > ?, ${taskSort}`).all(today, today)
    const current = analytics.overview('today')
    res.json({ today, ...games, ...tasks, ...metrics, impressions: current.metrics.impressions,
      ...(current.tap_position_summary && { tap_position_summary: current.tap_position_summary }),
      has_metrics: Boolean(metrics?.has_metrics || current.tap_position_summary?.measured), focus_tasks: focus })
  })

  app.get('/api/games', (req, res) => {
    const { status, platform_id, q } = gameQuery.parse(req.query)
    const where: string[] = []
    const values: SQLInputValue[] = []
    if (status) { where.push('g.status = ?'); values.push(status) }
    if (platform_id) {
      where.push('EXISTS (SELECT 1 FROM game_platforms gp WHERE gp.game_id = g.id AND gp.platform_id = ?)')
      values.push(platform_id)
    }
    if (q) {
      where.push("INSTR(LOWER(g.name || ' ' || g.slug || ' ' || COALESCE(g.description, '')), LOWER(?)) > 0")
      values.push(q)
    }
    const filter = where.length ? ' WHERE ' + where.join(' AND ') : ''
    const rows = db.prepare(gameSelect + filter + ' ORDER BY g.created_at, g.rowid').all(...values)
    res.json(rows.map(row => ({ ...row, platforms: bindings.all(row.id as string) })))
  })
  app.post('/api/games', (req, res) => {
    const data = gameInput.partial({ status: true }).parse(req.body)
    const id = insert('games', data)
    res.status(201).json(getGame(id))
  })
  app.get('/api/games/:id', (req, res) => res.json(getGame(req.params.id)))
  app.patch('/api/games/:id', (req, res) => {
    const { id } = req.params
    requireRow('games', id)
    patch('games', id, gameInput.partial().parse(req.body))
    res.json(getGame(id))
  })
  app.delete('/api/games/:id', (req, res) => {
    deleteRow('games', req.params.id)
    res.sendStatus(204)
  })
  app.get('/api/games/:id/metrics', (req, res) => {
    const { id } = req.params
    requireRow('games', id)
    const historical = req.query.days === '30'
    const current = new Date()
    const today = calendarDate(0, current)
    const start = calendarDate(historical ? -30 : -6, current)
    const end = calendarDate(historical ? -1 : 0, current)
    const tapApp = db.prepare("SELECT platform_app_id FROM game_platforms WHERE game_id=? AND platform_id='taptap'").get(id)?.platform_app_id
    const synthetic = new Set(typeof tapApp === 'string' && tapApp.startsWith('demo-') ? [id] : [])
    const rows = db.prepare(`
      SELECT m.*, p.name AS platform_name, COALESCE(m.currency, p.currency) AS metric_currency
      FROM ${reportedDailyMetrics(db)} m JOIN platforms p ON p.id = m.platform_id
      WHERE m.game_id = ? AND m.stat_date BETWEEN ? AND ? ORDER BY m.stat_date DESC, p.rowid
    `).all(id, start, end) as unknown as Array<PositionProjectionRow & Record<string, unknown>>
    const measured = tapPosition.daily(start, end, current, id)
    const conversions = new Map(miniConversion.daily(start, end, current, id).map(sample => [sample.stat_date, sample]))
    res.json(projectTapPosition(rows, measured, synthetic, position => ({
      id: -Date.parse(position.stat_date), game_id: id, platform_id: 'taptap', platform_name: 'TapTap', stat_date: position.stat_date,
      impressions: position.impressions, is_final: Number(position.is_final), metric_currency: 'CNY', dau: null,
      estimated_dau: null, d1_retention: null, revenue: null, revenue_cny: null, rating: null, avg_playtime_sec: null,
      source: 'taptap_position_explicit', synced_at: position.sampled_at, tap_position: position,
      extra_metrics_json: JSON.stringify({ click_rate: position.ctr, position_clicks: position.clicks }),
    })).sort((a, b) => b.stat_date.localeCompare(a.stat_date)).map(({ metric_currency, tap_position, legacy_position, ...row }) => {
      let extra_metrics: Record<string, unknown> | null = null
      if (typeof row.extra_metrics_json === 'string') {
        try { extra_metrics = JSON.parse(row.extra_metrics_json) } catch { /* Historical snapshot. */ }
      }
      const conversion = row.platform_id === 'taptap' ? conversions.get(String(row.stat_date)) : undefined
      if (row.platform_id === 'taptap' && isTapPositionApp(tapApp)) {
        extra_metrics = { ...extra_metrics, mini_app_start_rate: conversion?.rate ?? null }
      }
      return { ...row, ...(row.platform_id === 'taptap' && row.dau_is_final === 0 && String(row.stat_date) < today
        && { dau: null, estimated_dau: null }), currency: metric_currency, extra_metrics,
        ...(conversion && { mini_conversion: conversion }),
        ...(row.platform_id === 'taptap' && isTapPositionApp(tapApp) && {
          tap_position: groupTapPositionView(tap_position ? [tap_position] : [], [], 1, undefined, undefined,
            legacyTapPositionView([{ ...row, legacy_position }]))
        }) }
    }))
  })

  const analytics = createAnalytics(db)
  app.get('/api/analytics/overview', (req, res) => {
    const { range } = overviewQuery.parse(req.query)
    res.json(analytics.overview(range))
  })
  app.get('/api/analytics/by-platform', (req, res) => {
    const { platform_id, range } = platformQuery.parse(req.query)
    if (platform_id !== 'all') requireRow('platforms', platform_id)
    res.json(analytics.byPlatform(platform_id, range))
  })
  app.get('/api/analytics/by-game', (req, res) => {
    const { game_id, range } = gameAnalyticsQuery.parse(req.query)
    requireRow('games', game_id)
    res.json(analytics.byGame(game_id, range))
  })

  const rulesByPlatform = db.prepare('SELECT * FROM platform_kpi_rules WHERE platform_id = ? ORDER BY rowid')
  function withRules(row: Record<string, unknown>) {
    return { ...row, kpi_rules: rulesByPlatform.all(row.id as string) }
  }
  app.get('/api/platforms', (_req, res) => {
    res.json(db.prepare('SELECT * FROM platforms ORDER BY rowid').all().map(withRules))
  })
  app.post('/api/platforms', (req, res) => {
    const data = platformInput.partial({ region: true, currency: true, enabled: true })
      .extend({ id: platformIdInput }).parse(req.body)
    if (!db.prepare('INSERT INTO platforms (id, name, region, currency, enabled) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING')
      .run(data.id, data.name, data.region ?? 'CN', data.currency ?? 'CNY', data.enabled ?? 1).changes) {
      throw new HttpError(409, '此平台标识已存在')
    }
    res.status(201).json(withRules(requireRow('platforms', data.id)))
  })
  app.patch('/api/platforms/:id', (req, res) => {
    const { id } = req.params
    requireRow('platforms', id)
    patch('platforms', id, platformInput.partial().parse(req.body))
    res.json(withRules(requireRow('platforms', id)))
  })
  app.post('/api/platforms/:id/kpi-rules', (req, res) => {
    requireRow('platforms', req.params.id)
    const data = ruleInput.partial({ operator: true }).parse(req.body)
    validateRule({ ...data, operator: data.operator ?? '>=' })
    const id = insert('platform_kpi_rules', { ...data, platform_id: req.params.id })
    res.status(201).json(requireRow('platform_kpi_rules', id))
  })
  app.patch('/api/kpi-rules/:ruleId', (req, res) => {
    const { ruleId } = req.params
    const existing = requireRow('platform_kpi_rules', ruleId)
    const data = ruleInput.partial().parse(req.body)
    validateRule({ operator: existing.operator, target_value: existing.target_value, warning_value: existing.warning_value, ...data })
    patch('platform_kpi_rules', ruleId, data)
    res.json(requireRow('platform_kpi_rules', ruleId))
  })
  app.delete('/api/kpi-rules/:ruleId', (req, res) => {
    deleteRow('platform_kpi_rules', req.params.ruleId)
    res.sendStatus(204)
  })
  app.put('/api/games/:id/platforms/:platformId', (req, res) => {
    const { id, platformId } = req.params
    requireRow('games', id)
    requireRow('platforms', platformId)
    const data = bindingInput.partial().parse(req.body)
    const fields = { platform_app_id: null, live_version: null, review_status: 'live', store_url: null, ...data }
    const keys = Object.keys(data)
    const conflict = keys.length ? 'DO UPDATE SET ' + keys.map(key => `${key} = excluded.${key}`).join(', ') : 'DO NOTHING'
    db.prepare(`
      INSERT INTO game_platforms (id,game_id,platform_id,platform_app_id,live_version,review_status,store_url)
      VALUES (?,?,?,?,?,?,?) ON CONFLICT(game_id,platform_id) ${conflict}
    `).run(randomUUID(), id, platformId, fields.platform_app_id, fields.live_version, fields.review_status, fields.store_url)
    res.json(bindings.all(id).find(row => row.platform_id === platformId))
  })
  app.delete('/api/games/:id/platforms/:platformId', (req, res) => {
    if (!db.prepare('DELETE FROM game_platforms WHERE game_id = ? AND platform_id = ?')
      .run(req.params.id, req.params.platformId).changes) throw new HttpError(404, '平台绑定不存在')
    res.sendStatus(204)
  })

  app.get('/api/games/:id/versions', (req, res) => {
    requireRow('games', req.params.id)
    res.json(db.prepare(`SELECT * FROM game_versions WHERE game_id = ? ORDER BY ${versionSort}`).all(req.params.id))
  })
  app.post('/api/games/:id/versions', (req, res) => {
    const gameId = req.params.id
    requireRow('games', gameId)
    const data = versionInput.partial({ status: true }).parse(req.body)
    const id = insert('game_versions', { ...data, game_id: gameId })
    res.status(201).json(requireRow('game_versions', id))
  })
  app.patch('/api/versions/:id', (req, res) => {
    const { id } = req.params
    requireRow('game_versions', id)
    patch('game_versions', id, versionInput.partial().parse(req.body))
    res.json(requireRow('game_versions', id))
  })
  app.delete('/api/versions/:id', (req, res) => {
    deleteRow('game_versions', req.params.id)
    res.sendStatus(204)
  })

  app.get('/api/tasks', (req, res) => {
    const filters = taskQuery.parse(req.query)
    const entries = Object.entries(filters)
    const where = entries.length ? ' WHERE ' + entries.map(([key]) => `t.${key} = ?`).join(' AND ') : ''
    res.json(db.prepare(taskSelect + where + ' ORDER BY ' + taskSort).all(...entries.map(([, value]) => value)))
  })
  app.post('/api/tasks', (req, res) => {
    const data = taskInput.partial({ priority: true, status: true }).parse(req.body)
    validateTaskLinks(data.game_id ?? null, data.version_id ?? null, data.platform_id ?? null)
    const id = insert('tasks', { ...data, completed_at: data.status === 'done' ? new Date().toISOString() : null })
    res.status(201).json(getTask(id))
  })
  app.patch('/api/tasks/:id', (req, res) => {
    const { id } = req.params
    const existing = requireRow('tasks', id)
    const data = taskInput.partial().parse(req.body)
    const merged = { ...existing, ...data }
    validateTaskLinks(merged.game_id, merged.version_id, merged.platform_id)
    patch('tasks', id, data.status && data.status !== existing.status
      ? { ...data, completed_at: data.status === 'done' ? new Date().toISOString() : null }
      : data)
    res.json(getTask(id))
  })
  app.delete('/api/tasks/:id', (req, res) => {
    deleteRow('tasks', req.params.id)
    res.sendStatus(204)
  })

  app.get('/api/goals', (_req, res) => {
    res.json(db.prepare('SELECT * FROM goals ORDER BY week_start DESC, rowid').all())
  })
  app.post('/api/goals', (req, res) => {
    const id = insert('goals', goalInput.parse(req.body))
    res.status(201).json(requireRow('goals', id))
  })
  app.put('/api/goals/:id', (req, res) => {
    const { id } = req.params
    requireRow('goals', id)
    patch('goals', id, { ...goalInput.parse(req.body), updated_at: new Date().toISOString() })
    res.json(requireRow('goals', id))
  })
  app.delete('/api/goals/:id', (req, res) => {
    deleteRow('goals', req.params.id)
    res.sendStatus(204)
  })

  app.use('/api', (_req, res) => res.status(404).json({ error: '接口不存在' }))
  if (clientDir && existsSync(join(clientDir, 'index.html'))) {
    app.use(express.static(clientDir))
    app.get('/{*path}', (_req, res) => res.sendFile(join(clientDir, 'index.html')))
  }
  const errors: ErrorRequestHandler = (error, _req, res, _next) => {
    if (error instanceof HttpError) { res.status(error.status).json({ error: error.message }); return }
    if (error instanceof z.ZodError) {
      const issue = error.issues[0]
      const field = issue.path.join('.')
      res.status(400).json({ error: field ? `请检查字段 ${field} 的值` : '请求格式无效' })
      return
    }
    if (error?.errcode === 2067) { res.status(409).json({ error: '此标识或版本号已存在' }); return }
    if (error?.type === 'entity.parse.failed') { res.status(400).json({ error: 'JSON 格式无效' }); return }
    if (error?.type === 'entity.too.large') { res.status(413).json({ error: '请求内容过长' }); return }
    console.error(error)
    res.status(500).json({ error: '服务器处理失败' })
  }
  app.use(errors)
  return app
}
