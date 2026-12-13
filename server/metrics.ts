import type { DatabaseSync } from 'node:sqlite'
import { Router } from 'express'
import { z } from 'zod'
import type { CsvPreview, MetricWriteError, MetricWriteResult } from '../shared/model.js'
import { parseCsv } from './csv.js'
import { calendarDate } from './db.js'
import type { SyncService } from './sync.js'

const id = z.string().trim().min(1).max(128)
const nonnegative = z.number().min(0).max(Number.MAX_SAFE_INTEGER)
const count = nonnegative.int().nullish()
const amount = nonnegative.nullish()
const snapshot = z.object({
  game_id: id.optional(), game_slug: id.optional(),
  platform_id: id, stat_date: z.iso.date(), is_final: z.boolean().optional(),
  impressions: count, dau: count, estimated_dau: count,
  d1_retention: z.number().min(0).max(100).nullish(),
  revenue: z.number().nullish(), revenue_cny: z.number().nullish(),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).nullish(),
  rating: amount, avg_playtime_sec: count,
  extra_metrics: z.record(z.string().min(1).max(120), z.json()).nullish(),
  source: z.string().trim().min(1).max(64).optional(),
})
const identity = snapshot.pick({ game_id: true, game_slug: true, platform_id: true, stat_date: true })
const batch = z.object({ sync_job_id: id.optional(), records: z.array(z.unknown()).min(1).max(500) })
const csvInput = z.object({ csv: z.string().max(100_000).refine(value => Boolean(value.trim())), preview: z.boolean().default(false) })

function exchangeRates(config?: string): ReadonlyMap<string, number> {
  const rates = new Map([['USD', 7.2], ['CNY', 1]])
  if (!config) return rates
  const overrides = z.record(z.string().regex(/^[A-Z]{3}$/), z.number().positive()).parse(JSON.parse(config))
  for (const [currency, rate] of Object.entries(overrides)) rates.set(currency, rate)
  return rates
}

function estimateDau(dau: number, date: string, now: Date) {
  const sinceMidnight = (now.getTime() - Date.parse(date + 'T00:00:00+08:00')) / 3_600_000
  const multiplier = Math.min(4, 24 / Math.max(1, sinceMidnight))
  return Math.min(Number.MAX_SAFE_INTEGER, Math.round(dau * multiplier))
}

function fieldError(error: z.ZodError) {
  const field = error.issues[0]?.path.join('.')
  return field ? '请检查字段 ' + field + ' 的值' : '记录格式无效'
}

function readSnapshot(row: Record<string, unknown>, platformCurrency: string) {
  const { extra_metrics_json, ...data } = row
  return {
    ...data,
    currency: row.currency ?? platformCurrency,
    is_final: Boolean(row.is_final),
    extra_metrics: typeof extra_metrics_json === 'string' ? JSON.parse(extra_metrics_json) : null,
  }
}

export function createMetricsRouter(db: DatabaseSync, sync: SyncService) {
  const router = Router()
  const rates = exchangeRates(process.env.METRICS_FX_RATES)
  const findGame = db.prepare('SELECT id, slug FROM games WHERE id = ?')
  const findSlug = db.prepare('SELECT id, slug FROM games WHERE slug = ?')
  const findPlatform = db.prepare('SELECT currency FROM platforms WHERE id = ?')
  const read = db.prepare('SELECT * FROM daily_metrics WHERE game_id = ? AND platform_id = ? AND stat_date = ?')
  const columns = [
    'game_id', 'platform_id', 'stat_date', 'is_final', 'impressions', 'dau', 'estimated_dau', 'd1_retention',
    'revenue', 'currency', 'revenue_cny', 'rating', 'avg_playtime_sec', 'extra_metrics_json', 'source',
  ]
  const upsert = db.prepare(`
    INSERT INTO daily_metrics (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})
    ON CONFLICT(game_id, platform_id, stat_date) DO UPDATE SET
      ${columns.slice(3).map(column => column + ' = excluded.' + column).join(', ')},
      synced_at = CURRENT_TIMESTAMP
    WHERE excluded.source <> 'demo_sync' OR daily_metrics.source = 'demo_sync'
  `)

  function resolveIdentity(input: z.infer<typeof identity>) {
    const game = input.game_id ? findGame.get(input.game_id) : input.game_slug ? findSlug.get(input.game_slug) : undefined
    if (!game) throw new Error('游戏不存在，请检查 game_id 或 game_slug')
    if (input.game_slug && game.slug !== input.game_slug) throw new Error('game_id 与 game_slug 指向不同游戏')
    const platform = findPlatform.get(input.platform_id)
    if (!platform) throw new Error('平台不存在')
    return { gameId: game.id as string, platformCurrency: platform.currency as string }
  }

  function prepare(raw: unknown, source?: string, jobId?: string) {
    const parsed = snapshot.safeParse(raw)
    if (!parsed.success) throw new Error(fieldError(parsed.error))
    const input = parsed.data
    const { gameId, platformCurrency } = resolveIdentity(input)
    if (jobId) sync.validateRecord(jobId, input.platform_id, gameId)
    const recordSource = source ?? input.source ?? 'ai_sync'
    if (recordSource === 'demo_sync' && (!jobId || !sync.isReference(jobId))) {
      throw new Error('demo_sync 仅用于内置参考采集器')
    }
    const now = new Date()
    const today = calendarDate(0, now)
    const { platform_id, stat_date } = input
    const existing = source === 'manual' ? read.get(gameId, platform_id, stat_date) : undefined
    const previous = existing ? readSnapshot(existing, platformCurrency) : undefined
    const prior = previous ? snapshot.parse(previous) : undefined
    const data = { ...prior, ...input }
    const currency = data.currency ?? platformCurrency
    const isFinal = data.is_final ?? (stat_date < today)
    const estimated = data.estimated_dau ?? null
    const estimatedDau = isFinal ? null : estimated ??
      (stat_date === today && data.dau && data.dau > 0 ? estimateDau(data.dau, stat_date, now) : null)
    let revenueCny = input.revenue_cny ?? null
    if (input.revenue_cny === undefined && input.revenue === undefined && input.currency === undefined && prior) {
      revenueCny = prior.revenue_cny ?? null
    } else if (input.revenue_cny == null && data.revenue != null) {
      const rate = rates.get(currency)
      if (rate === undefined) throw new Error('缺少 ' + currency + ' 到 CNY 的汇率，请提供 revenue_cny 或配置 METRICS_FX_RATES')
      revenueCny = Math.round(data.revenue * rate * 100) / 100
      if (!Number.isFinite(revenueCny)) throw new Error('折算金额超出范围')
    }
    const values = [
      gameId, platform_id, stat_date, Number(isFinal), data.impressions ?? null, data.dau ?? null, estimatedDau,
      data.d1_retention ?? null, data.revenue ?? null, currency, revenueCny, data.rating ?? null,
      data.avg_playtime_sec ?? null, data.extra_metrics ? JSON.stringify(data.extra_metrics) : null, recordSource,
    ]
    const metrics = {
      impressions: data.impressions ?? null, dau: data.dau ?? null, estimated_dau: estimatedDau,
      d1_retention: data.d1_retention ?? null, revenue: data.revenue ?? null,
      rating: data.rating ?? null, avg_playtime_sec: data.avg_playtime_sec ?? null,
    }
    return { game_id: gameId, platform_id, stat_date, currency, metrics, values }
  }

  const messageOf = (error: unknown) => error instanceof Error ? error.message : '处理失败'
  router.post('/ingest', (req, res) => {
    const { sync_job_id, records } = batch.parse(req.body)
    const result: MetricWriteResult = { ingested: 0, skipped: 0, errors: [] }
    const handled = new Map<string, { ingested: number; skipped: number }>()
    for (const [index, raw] of records.entries()) {
      try {
        const { platform_id, values } = prepare(raw, undefined, sync_job_id)
        const counts = handled.get(platform_id) ?? { ingested: 0, skipped: 0 }
        const outcome = upsert.run(...values).changes ? 'ingested' : 'skipped'
        counts[outcome]++
        result[outcome]++
        handled.set(platform_id, counts)
      } catch (error) {
        const item: MetricWriteError = { index, message: messageOf(error) }
        if (raw && typeof raw === 'object' && 'platform_id' in raw && typeof raw.platform_id === 'string') {
          item.platform_id = raw.platform_id.trim().slice(0, 128)
        }
        result.errors.push(item)
      }
    }
    if (sync_job_id) sync.recordIngest(sync_job_id, handled, result.errors)
    res.json(result)
  })

  router.get('/manual', (req, res) => {
    const lookup = identity.parse(req.query)
    try {
      const { gameId, platformCurrency } = resolveIdentity(lookup)
      const row = read.get(gameId, lookup.platform_id, lookup.stat_date)
      res.json({ record: row ? readSnapshot(row, platformCurrency) : null })
    } catch (error) { res.status(400).json({ error: messageOf(error) }) }
  })

  router.post('/manual', (req, res) => {
    try {
      const { game_id, platform_id, stat_date, currency, values } = prepare(req.body, 'manual')
      upsert.run(...values)
      res.json({ ingested: 1, skipped: 0, errors: [], record: readSnapshot(read.get(game_id, platform_id, stat_date)!, currency) })
    } catch (error) { res.status(400).json({ error: messageOf(error) }) }
  })

  router.post('/import-csv', (req, res) => {
    const { csv, preview } = csvInput.parse(req.body)
    let rows: ReturnType<typeof parseCsv>
    try { rows = parseCsv(csv) }
    catch (error) { res.status(400).json({ error: messageOf(error) }); return }
    const result: CsvPreview = { valid: 0, ingested: 0, skipped: 0, records: [], errors: [] }
    for (const [index, row] of rows.entries()) {
      try {
        if (row.error) throw new Error(row.error)
        const { values, ...record } = prepare(row.data, 'csv')
        if (!preview) {
          upsert.run(...values)
          result.ingested++
        }
        result.valid++
        if (preview) result.records.push({ row: row.line, ...record })
      } catch (error) { result.errors.push({ index, row: row.line, message: messageOf(error) }) }
    }
    res.json(result)
  })
  return router
}
