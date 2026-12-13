import { exec } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'
import { Router } from 'express'
import { z } from 'zod'
import type { MetricWriteError, MetricWriteResult, SyncJob, SyncPlatformResult } from '../shared/model.js'
import { douyinCardPlatform } from '../shared/douyin-interest-card.js'
import { syncDouyinInterestCards } from './douyin-interest-card.js'
import { calendarDate } from './db.js'

const runCommand = promisify(exec)
const id = z.string().trim().min(1).max(128)
const triggerInput = z.object({
  platform_id: id.default('all'),
  game_id: id.nullish(),
  trigger_type: z.enum(['manual', 'scheduled']).default('manual'),
})
const logsQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) })

export interface SyncOptions {
  command?: string
  referenceFailures?: string[]
  recoverInterrupted?: boolean
}

const timeoutMs = 120_000

function summary(job: SyncJob) {
  const completed = job.platforms.filter(platform => ['failed', 'success'].includes(platform.status)).length
  const failed = job.platforms.filter(platform => platform.status === 'failed').length
  const ingested = job.platforms.reduce((total, platform) => total + platform.ingested, 0)
  job.progress = { completed, total: job.platforms.length }
  if (completed === job.platforms.length) {
    job.status = failed === 0 ? 'success' : failed === completed ? 'failed' : 'partial_failed'
    job.finished_at = new Date().toISOString()
  }
  job.message = `已完成 ${completed}/${job.platforms.length} 个平台，${failed} 个失败，写入 ${ingested} 条`
}

function fromRow(row: Record<string, unknown>): SyncJob {
  const { platform_results_json, ...job } = row
  const platforms: SyncPlatformResult[] = typeof platform_results_json === 'string' ? JSON.parse(platform_results_json) : []
  const completed = platforms.filter(platform => platform.status === 'success' || platform.status === 'failed').length
  return { ...job, platforms, progress: { completed, total: platforms.length } } as SyncJob
}

function commandError(error: unknown) {
  if (error && typeof error === 'object' && 'killed' in error && error.killed) return '采集命令执行超时'
  if (error && typeof error === 'object' && 'stderr' in error && typeof error.stderr === 'string' && error.stderr.trim()) {
    return error.stderr.trim().slice(0, 500)
  }
  if (error && typeof error === 'object' && 'code' in error && error.code !== undefined) {
    return '采集命令退出，错误代码 ' + String(error.code)
  }
  return error instanceof Error ? error.message.slice(0, 500) : '采集失败'
}

export function createSync(db: DatabaseSync, options: SyncOptions = {}) {
  const router = Router()
  const command = options.command ?? process.env.SYNC_COMMAND?.trim()
  const referenceFailures = options.referenceFailures ??
    (process.env.SYNC_REFERENCE_FAIL_PLATFORMS ?? '').split(',').map(value => value.trim())
  const read = db.prepare('SELECT * FROM sync_logs WHERE id = ?')
  const write = db.prepare(`
    UPDATE sync_logs SET status = ?, message = ?, finished_at = ?, platform_results_json = ? WHERE id = ?
  `)
  function save(job: SyncJob) {
    summary(job)
    write.run(job.status, job.message, job.finished_at, JSON.stringify(job.platforms), job.id)
  }

  if (options.recoverInterrupted) {
    for (const row of db.prepare("SELECT * FROM sync_logs WHERE status = 'running'").all()) {
      const job = fromRow(row)
      for (const platform of job.platforms.filter(item => ['running', 'pending'].includes(item.status))) {
        platform.status = 'failed'
        platform.errors.push('服务已重启，请重新同步')
      }
      if (job.platforms.length) save(job)
      else write.run('failed', '服务已重启，请重新同步', new Date().toISOString(), '[]', job.id)
    }
  }

  function get(jobId: string) {
    const row = read.get(jobId)
    return row ? fromRow(row) : undefined
  }

  function validateRecord(jobId: string, platformId: string, gameId: string) {
    const job = get(jobId)
    if (!job?.mode) return
    if (job.status !== 'running' || !job.platforms.some(item => item.platform_id === platformId && item.status === 'running')) {
      throw new Error('此平台不在该任务的当前采集范围内')
    }
    if (job.game_id && job.game_id !== gameId) throw new Error('记录的游戏超出同步任务范围')
  }

  function recordIngest(jobId: string, counts: ReadonlyMap<string, { ingested: number; skipped: number }>,
    errors: MetricWriteError[]) {
    const job = get(jobId)
    if (!job) return
    if (!job.mode) {
      const ingested = [...counts.values()].reduce((total, item) => total + item.ingested, 0)
      db.prepare('UPDATE sync_logs SET message = ? WHERE id = ?')
        .run(`本批写入 ${ingested} 条，${errors.length} 条失败`, jobId)
      return
    }
    const platform = job.platforms.find(item => item.status === 'running')
    if (!platform) return
    const result = counts.get(platform.platform_id)
    platform.ingested += result?.ingested ?? 0
    platform.skipped += result?.skipped ?? 0
    for (const error of errors.slice(0, 50)) {
      if (platform.errors.length >= 50) break
      const prefix = error.platform_id && error.platform_id !== platform.platform_id ? `（${error.platform_id}）` : ''
      const message = `第 ${error.index + 1} 条${prefix} · ${error.message}`
      if (!platform.errors.includes(message)) platform.errors.push(message)
    }
    save(job)
  }

  const referenceSnapshots = db.prepare(`
    SELECT m.*, COALESCE(m.currency, p.currency) AS metric_currency FROM game_platforms gp
    JOIN platforms p ON p.id = gp.platform_id
    JOIN daily_metrics m ON m.game_id = gp.game_id AND m.platform_id = gp.platform_id
    WHERE gp.platform_id = ? AND (? IS NULL OR gp.game_id = ?) AND gp.platform_app_id LIKE 'demo-%'
      AND m.stat_date = (SELECT MAX(d.stat_date) FROM daily_metrics d
        WHERE d.game_id = gp.game_id AND d.platform_id = gp.platform_id AND d.stat_date <= ?)
    ORDER BY gp.rowid
  `)
  async function referenceCollect(job: SyncJob, platform: SyncPlatformResult, ingestUrl: string) {
    if (referenceFailures.includes(platform.platform_id)) throw new Error('参考采集器模拟失败：平台后台 Cookie 过期，请重新登录')
    const records = referenceSnapshots.all(platform.platform_id, job.game_id, job.game_id, calendarDate())
      .map(({ extra_metrics_json, metric_currency, ...row }) => ({
        ...row,
        extra_metrics: typeof extra_metrics_json === 'string' ? JSON.parse(extra_metrics_json) : null,
        is_final: Boolean(row.is_final),
        currency: metric_currency,
        source: 'demo_sync',
      }))
    if (!records.length) throw new Error('暂无可回放的本地示例快照。请配置 SYNC_COMMAND 接入平台采集')
    const response = await fetch(ingestUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sync_job_id: job.id, records }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) throw new Error('参考采集器回调失败，HTTP ' + response.status)
    await response.json() as MetricWriteResult
  }

  async function execute(jobId: string, ingestUrl: string) {
    const initial = get(jobId)!
    for (const [index] of initial.platforms.entries()) {
      const job = get(jobId)!
      const platform = job.platforms[index]
      platform.status = 'running'
      save(job)
      let failure: string | undefined
      let official: Awaited<ReturnType<typeof syncDouyinInterestCards>> | undefined
      try {
        if (platform.platform_id === douyinCardPlatform) {
          official = await syncDouyinInterestCards(db, { game_id: job.game_id })
        } else if (command) {
          await runCommand(command, {
            env: { ...process.env, SYNC_JOB_ID: job.id, SYNC_PLATFORM_ID: platform.platform_id,
              SYNC_GAME_ID: job.game_id ?? '', INGEST_URL: ingestUrl },
            timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 64 * 1024,
          })
        } else {
          await referenceCollect(job, platform, ingestUrl)
        }
      } catch (error) { failure = commandError(error) }
      const current = get(jobId)!
      const outcome = current.platforms[index]
      if (official) Object.assign(outcome, official)
      if (failure) outcome.errors.push(failure)
      if (!outcome.errors.length && !outcome.ingested && !outcome.skipped) outcome.errors.push('采集器未回传有效记录')
      outcome.status = outcome.errors.length ? 'failed' : 'success'
      save(current)
    }
  }

  router.post('/trigger', (req, res) => {
    const { platform_id, game_id, trigger_type } = triggerInput.parse(req.body ?? {})
    if (game_id && !db.prepare('SELECT 1 FROM games WHERE id = ?').get(game_id)) {
      res.status(404).json({ error: '游戏不存在' })
      return
    }
    const targets = db.prepare(`
      SELECT p.id AS platform_id, p.name AS platform_name FROM platforms p
      WHERE p.enabled = 1 AND (? = 'all' OR p.id = ?)
        AND (? IS NULL OR EXISTS (SELECT 1 FROM game_platforms gp WHERE gp.platform_id = p.id AND gp.game_id = ?))
      ORDER BY p.rowid
    `).all(platform_id, platform_id, game_id ?? null, game_id ?? null)
    if (!targets.length) {
      res.status(400).json({ error: '所选范围没有可同步的启用平台' })
      return
    }
    const jobId = randomUUID()
    db.prepare(`
      INSERT INTO sync_logs (id, trigger_type, platform_id, status, game_id, mode, platform_results_json)
      VALUES (?, ?, ?, 'running', ?, ?, ?)
    `).run(jobId, trigger_type, platform_id, game_id ?? null, command || platform_id === douyinCardPlatform ? 'command' : 'reference',
      JSON.stringify(targets.map(target => ({ ...target, status: 'pending', ingested: 0, skipped: 0, errors: [] }))))
    const ingestUrl = `http://127.0.0.1:${req.socket.localPort}/api/metrics/ingest`
    res.status(202).json({ job_id: jobId })
    void execute(jobId, ingestUrl).catch(error => {
      console.error('同步任务异常', error)
      const job = get(jobId)
      if (!job || job.status !== 'running') return
      for (const platform of job.platforms.filter(item => ['running', 'pending'].includes(item.status))) {
        platform.status = 'failed'
        platform.errors.push('同步任务异常，请重试')
      }
      save(job)
    })
  })

  router.get('/status/:jobId', (req, res) => {
    const job = get(req.params.jobId)
    if (!job) { res.status(404).json({ error: '同步任务不存在' }); return }
    res.json(job)
  })
  router.get('/logs', (req, res) => {
    const { limit } = logsQuery.parse(req.query)
    res.json(db.prepare('SELECT * FROM sync_logs ORDER BY started_at DESC, rowid DESC LIMIT ?').all(limit).map(fromRow))
  })
  return { router, validateRecord, recordIngest, isReference: (jobId: string) => get(jobId)?.mode === 'reference' }
}

export type SyncService = ReturnType<typeof createSync>
