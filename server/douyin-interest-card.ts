import { execFile } from 'node:child_process'
import type { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'
import { douyinCardFields, douyinCardName, douyinCardPlatform, type DouyinCardField } from '../shared/douyin-interest-card.js'
import { calendarDate } from './db.js'

const run = promisify(execFile)
const source = 'douyin_interest_card_cli'
const projectId = process.env.DOUYIN_CARD_PROJECT_ID || 'card_demo_project_ext'
const slug = process.env.DOUYIN_CARD_GAME_SLUG || 'demo-game'
const projectUrl = (id: string) => `https://creator.douyin.com/creator-micro/ai-application/project/detail/${id}`

type MetricsPayload = {
  projectId?: string
  startDate?: string
  endDate?: string
  empty?: boolean
  metrics?: Array<{ name: string; unit: string; hasData?: boolean; value?: string | number }>
}

export function douyinCardDailyValues(data: MetricsPayload, id: string, date: string) {
  if (data.projectId !== id || data.startDate !== date || data.endDate !== date || !Array.isArray(data.metrics)) {
    throw Error('官方日报返回的项目或日期与请求不符')
  }
  const values: Record<string, number> = {}
  if (data.empty) return values
  for (const row of data.metrics) {
    if (row.hasData !== true || !Object.hasOwn(douyinCardFields, row.name)) continue
    const unit = douyinCardFields[row.name as DouyinCardField][1]
    const value = typeof row.value === 'number' ? row.value
      : typeof row.value === 'string' && /^\d+(?:\.\d+)?$/.test(row.value.trim()) ? Number(row.value) : NaN
    if (row.unit !== unit || !Number.isFinite(value) || value < 0 ||
        unit === 'count' && !Number.isSafeInteger(value) || unit === 'ratio' && value > 1) {
      throw Error(`官方日报指标 ${row.name} 的值或单位无法核对`)
    }
    values['douyin_' + row.name] = unit === 'ratio' ? value * 100 : value
  }
  return values
}

async function read<T>(id: string, args: string[]) {
  let stdout
  try {
    const response = await run('interest-card-cli', [...args, '--project', id, '--json'],
      { timeout: 15_000, maxBuffer: 2 * 1024 * 1024 })
    stdout = response.stdout
  } catch (error) {
    const failure = error as { code?: string; stdout?: string; killed?: boolean }
    if (failure.code === 'ENOENT') throw Error('未找到抖音兴趣卡官方 CLI')
    if (failure.killed) throw Error('抖音兴趣卡官方 CLI 查询超时')
    stdout = failure.stdout
  }
  let response
  try { response = JSON.parse(stdout ?? '') } catch { throw Error('抖音兴趣卡官方 CLI 没有返回有效 JSON') }
  if (!response.ok || !response.data) {
    const code = response.error?.code
    throw Error('抖音兴趣卡官方 CLI 查询失败' + (/^[A-Z_0-9]+$/.test(code ?? '') ? `（${code}）` : ''))
  }
  return response.data as T
}

type ReleasePayload = {
  projectId: string
  inFlight?: boolean
  onlineIssue?: unknown
  share?: { shareable?: boolean; reason?: string }
  onlineVersion?: { codeVersion?: string; status?: string; publishFinishTime?: string }
}

type Scope = { game_id?: string | null; now?: Date }

export async function syncDouyinInterestCards(db: DatabaseSync, { game_id = null, now = new Date() }: Scope = {}) {
  const result = { games: 0, ingested: 0, skipped: 0, errors: [] as string[], note: '' }
  const known = db.prepare('SELECT id FROM games WHERE slug=?').get(slug)?.id
  if (typeof known === 'string' && (!game_id || game_id === known)) {
    db.prepare("INSERT INTO platforms (id,name,region,currency) VALUES (?,?,'CN','CNY') ON CONFLICT(id) DO NOTHING")
      .run(douyinCardPlatform, douyinCardName)
    if (db.prepare('SELECT enabled FROM platforms WHERE id=?').get(douyinCardPlatform)?.enabled === 1) {
      db.prepare(`INSERT INTO game_platforms (id,game_id,platform_id,platform_app_id,review_status,store_url)
        SELECT ?,?,?,?,'pending',?
        WHERE NOT EXISTS (SELECT 1 FROM game_platforms WHERE platform_id=? AND platform_app_id=?)
        ON CONFLICT(game_id,platform_id) DO NOTHING`).run(douyinCardPlatform + ':' + known, known,
        douyinCardPlatform, projectId, projectUrl(projectId), douyinCardPlatform, projectId)
    }
  }
  const bindings = db.prepare(`SELECT gp.id, gp.game_id, gp.platform_app_id, g.name
    FROM game_platforms gp JOIN games g ON g.id=gp.game_id JOIN platforms p ON p.id=gp.platform_id
    WHERE p.id=? AND p.enabled=1 AND (? IS NULL OR g.id=?)`).all(douyinCardPlatform, game_id, game_id) as
    { id: string; game_id: string; platform_app_id: string | null; name: string }[]
  const save = db.prepare(`INSERT INTO daily_metrics
    (game_id,platform_id,stat_date,is_final,impressions,currency,source,extra_metrics_json,synced_at)
    VALUES (?,?,?,1,?,'CNY',?,?,?) ON CONFLICT(game_id,platform_id,stat_date) DO UPDATE SET
    impressions=COALESCE(excluded.impressions,daily_metrics.impressions),
    extra_metrics_json=json_patch(COALESCE(daily_metrics.extra_metrics_json,'{}'),excluded.extra_metrics_json),
    is_final=1,synced_at=excluded.synced_at
    WHERE daily_metrics.source=excluded.source AND daily_metrics.synced_at<=excluded.synced_at AND
      (daily_metrics.is_final<>1 OR COALESCE(daily_metrics.extra_metrics_json,'{}') IS NOT
        json_patch(COALESCE(daily_metrics.extra_metrics_json,'{}'),excluded.extra_metrics_json))`)
  let reported = 0
  let checked = 0
  for (const binding of bindings) {
    const id = binding.platform_app_id
    if (!id || !/^card_[0-9]+_ext$/.test(id) || bindings.some(other => other.id !== binding.id && other.platform_app_id === id)) {
      result.errors.push(`${binding.name} 的兴趣卡项目 ID 未核实或重复`)
      continue
    }
    try {
      const status = await read<ReleasePayload>(id, ['review', 'status'])
      if (status.projectId !== id) throw Error('发布状态返回的项目与绑定不符')
      const current = status.onlineVersion
      const live = status.share?.shareable === true && current?.status === 'success' && !status.onlineIssue
      const restricted = status.share?.reason === 'card_restricted' || !!status.onlineIssue
      if (live) {
        const version = current.codeVersion
        const published = new Date(Number(current.publishFinishTime) * 1000)
        if (version && Number.isFinite(published.getTime()) && published.getTime() > 0) {
          db.prepare("UPDATE game_platforms SET live_version=?,review_status='live',store_url=? WHERE id=?")
            .run(version, projectUrl(id), binding.id)
          db.prepare(`INSERT INTO game_versions (id,game_id,version_code,title,status,changelog,released_date)
            VALUES (?,?,?,'抖音兴趣卡 · 正式上线','released','来源：抖音兴趣卡创作者中心发布回执。',?)
            ON CONFLICT(game_id,version_code) DO NOTHING`)
            .run(douyinCardPlatform + ':' + binding.game_id + ':' + version, binding.game_id, version, calendarDate(0, published))
        }
      } else if (restricted) {
        db.prepare("UPDATE game_platforms SET review_status='offline' WHERE id=?").run(binding.id)
      } else if (!current && status.share?.reason === 'not_online') {
        db.prepare("UPDATE game_platforms SET review_status=? WHERE id=?")
          .run(status.inFlight ? 'reviewing' : 'pending', binding.id)
      }
      result.games++
      for (const offset of [3, 2, 1]) {
        const date = calendarDate(-offset, now)
        const sampled = new Date().toISOString()
        try {
          const data = await read<MetricsPayload>(id, ['data', 'metrics', '--start', date, '--end', date])
          const values = douyinCardDailyValues(data, id, date)
          checked++
          if (Object.keys(values).length) {
            reported++
            result.ingested += Number(save.run(binding.game_id, douyinCardPlatform, date, values.douyin_show_cnt ?? null,
              source, JSON.stringify(values), sampled).changes)
          }
          result.skipped++
        } catch (error) {
          result.errors.push(`${binding.name} ${date}：${(error as Error).message}`)
        }
      }
    } catch (error) {
      result.errors.push(`${binding.name}：${(error as Error).message}`)
    }
  }
  result.skipped -= result.ingested
  if (!bindings.length) result.skipped++
  result.note = !bindings.length ? '暂无已绑定且启用的兴趣卡' : !checked ? '未取得官方日报'
    : `完成 ${checked} 个卡片日查询，其中 ${reported} 个有有效读数 · 截至 ${calendarDate(-1, now)}（北京时间）`
  return result
}
