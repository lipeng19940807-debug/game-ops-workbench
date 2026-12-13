/**
 * 通用平台数据采集器示例（供 SYNC_COMMAND 对接参考）
 *
 * 工作台点击「一键更新」或定时触发 POST /api/sync/trigger 时，
 * 后端会按启用平台逐个拉起 SYNC_COMMAND，并注入以下环境变量：
 *   - SYNC_JOB_ID:      本次同步任务 ID
 *   - SYNC_PLATFORM_ID: 当前负责采集的平台 ID（如 taptap / wechat / steam）
 *   - SYNC_GAME_ID:     指定游戏 ID（为空表示采集该平台下全部已绑定游戏）
 *   - INGEST_URL:       入库接口地址（默认 http://127.0.0.1:3001/api/metrics/ingest）
 *
 * 用法示例：
 *   SYNC_COMMAND='node scripts/example-collector.mjs' pnpm start
 */

const jobId = process.env.SYNC_JOB_ID || undefined
const platformId = process.env.SYNC_PLATFORM_ID || 'taptap'
const gameId = process.env.SYNC_GAME_ID || ''
const ingestUrl = process.env.INGEST_URL || 'http://127.0.0.1:3001/api/metrics/ingest'

const beijingDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date())

async function main() {
  // 在此处替换为真实的平台 API / CLI / 浏览器只读采集逻辑
  const sampleRecord = {
    ...(gameId ? { game_id: gameId } : { game_slug: 'fog-diner' }),
    platform_id: platformId,
    stat_date: beijingDate,
    is_final: false,
    impressions: 12000,
    dau: 1680,
    d1_retention: 34.5,
    revenue: 256.8,
    currency: platformId === 'steam' ? 'USD' : 'CNY',
    rating: 8.4,
    avg_playtime_sec: 720,
    extra_metrics: { click_rate: 10.4 },
    source: 'ai_sync',
  }

  const res = await fetch(ingestUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...(jobId ? { sync_job_id: jobId } : {}),
      records: [sampleRecord],
    }),
  })

  if (!res.ok) {
    const text = await res.text()
    console.error(`[${platformId}] 入库失败 (${res.status}): ${text}`)
    process.exit(1)
  }

  const summary = await res.json()
  console.log(`[${platformId}] 同步完成:`, JSON.stringify(summary))
}

main().catch(err => {
  console.error(`[${platformId}] 采集异常:`, err instanceof Error ? err.message : String(err))
  process.exit(1)
})
