const beijingDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' })
const officialDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value
const readTime = value => typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value) && officialDate(value.slice(0, 10))
  ? new Date(value) : null

/** Ingest only the daily DAU(账号) column from the official account-active report. */
export function writeTapDbAccountDau(db, reports, now = new Date()) {
  if (!Array.isArray(reports) || !Number.isFinite(now.getTime())) throw new Error('TapDB 活跃账号快照无效')
  const result = { daily: 0, hourly: 0, skipped: 0, issues: [], games: [] }
  const issue = (appId, reason, date) => { result.issues.push({ appId, ...(date && { date }), reason }); result.skipped++ }
  const matches = db.prepare(`SELECT game_id AS gameId FROM game_platforms
    WHERE platform_id = 'taptap' AND platform_app_id = ?`)
  const daily = db.prepare(`INSERT INTO tapdb_account_daily (game_id,app_id,stat_date,sampled_at,is_final,dau)
    VALUES (?,?,?,?,?,?) ON CONFLICT(game_id,app_id,stat_date) DO UPDATE SET
      sampled_at = excluded.sampled_at, is_final = excluded.is_final, dau = excluded.dau, estimated_dau = NULL
    WHERE excluded.sampled_at > tapdb_account_daily.sampled_at AND excluded.is_final >= tapdb_account_daily.is_final`)
  const hourly = db.prepare(`INSERT INTO tapdb_account_hourly (game_id,app_id,hour_start,sampled_at,stat_date,dau)
    VALUES (?,?,?,?,?,?) ON CONFLICT(game_id,app_id,hour_start) DO UPDATE SET
      sampled_at = excluded.sampled_at, stat_date = excluded.stat_date, dau = excluded.dau, estimated_dau = NULL
    WHERE excluded.sampled_at > tapdb_account_hourly.sampled_at`)
  const accepted = new Map()

  db.exec('BEGIN IMMEDIATE')
  try {
    for (const report of reports) {
      const appId = typeof report?.appId === 'string' && /^\d{1,24}$/.test(report.appId) ? report.appId : null
      const observed = readTime(report?.sampledAt)
      if (!appId || !observed || !Number.isFinite(observed.getTime()) || observed > now || !Array.isArray(report.points)) {
        issue(appId, '应用 ID、采样时间或报表结构无效')
        continue
      }
      const bindings = matches.all(appId)
      if (bindings.length !== 1) { issue(appId, bindings.length ? '应用绑定有歧义' : '未找到应用绑定'); continue }
      const { gameId } = bindings[0]
      const observedDay = beijingDate.format(observed)
      const sampledAt = observed.toISOString()
      const hourStart = sampledAt.slice(0, 13) + ':00:00.000Z'
      const rows = new Map()
      for (const point of report.points) {
        if (!officialDate(point?.date) || point.date > observedDay || !Number.isSafeInteger(point?.dau) || point.dau < 0) {
          issue(appId, '统计日期或账号日活无效', officialDate(point?.date) ? point.date : undefined)
          continue
        }
        if (!rows.has(point.date)) rows.set(point.date, point.dau)
        else if (rows.get(point.date) !== point.dau) rows.set(point.date, null)
      }
      for (const [date, dau] of rows) {
        if (dau === null) { issue(appId, '同一统计日的账号日活冲突', date); continue }
        const isFinal = Number(date < observedDay)
        result.daily += daily.run(gameId, appId, date, sampledAt, isFinal, dau).changes
        if (!isFinal) result.hourly += hourly.run(gameId, appId, hourStart, sampledAt, date, dau).changes
        accepted.set(appId, gameId)
      }
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  result.games = [...accepted].map(([appId, gameId]) => ({ appId, gameId }))
  return result
}
