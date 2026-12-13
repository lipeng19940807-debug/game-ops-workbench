import type { DatabaseSync } from 'node:sqlite'

export function hasTapDbTable(db: DatabaseSync, kind: 'daily' | 'hourly') {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get('tapdb_account_' + kind))
}

// Project account counts only for the exact current unique official app binding. Old device reads
// remain in their original tables and cannot overwrite or fill gaps in account data.
function matchingApp(game: string, app: string) {
  return `EXISTS(SELECT 1 FROM game_platforms gp WHERE gp.game_id = ${game} AND gp.platform_id = 'taptap'
    AND gp.platform_app_id = ${app}) AND 1 = (SELECT COUNT(*) FROM game_platforms gp
    WHERE gp.platform_id = 'taptap' AND gp.platform_app_id = ${app})`
}

export const currentTapDbApp = (tableAlias: string) => matchingApp(`${tableAlias}.game_id`, `${tableAlias}.app_id`)

// Seeded example games retain their isolated sample data, never a fallback for real bindings.
const syntheticDemo = (game: string) => `EXISTS(SELECT 1 FROM game_platforms demo WHERE demo.game_id = ${game}
  AND demo.platform_id = 'taptap' AND demo.platform_app_id LIKE 'demo-%')`

export function reportedDailyMetrics(db: DatabaseSync) {
  const available = hasTapDbTable(db, 'daily')
  const dau = available ? 'a.dau' : 'NULL'
  const forecast = available ? 'CASE WHEN a.is_final = 0 THEN a.estimated_dau END' : 'NULL'
  const accountMetadata = available ? "CASE WHEN a.dau IS NOT NULL THEN 'taptap_tapdb_account' END AS dau_source, a.is_final AS dau_is_final" : 'NULL AS dau_source, NULL AS dau_is_final'
  const onlyVerified = `m.platform_id = 'taptap' AND NOT (${syntheticDemo('m.game_id')})`
  return `(SELECT m.id, m.game_id, m.platform_id, m.stat_date, m.is_final,
    m.impressions, CASE WHEN ${onlyVerified} THEN ${dau} ELSE m.dau END AS dau,
    CASE WHEN ${onlyVerified} THEN ${forecast} ELSE m.estimated_dau END AS estimated_dau,
    m.d1_retention, m.revenue, m.currency, m.revenue_cny, m.rating, m.avg_playtime_sec,
    m.extra_metrics_json, m.source, m.synced_at, ${accountMetadata}
    FROM daily_metrics m ${available ? `LEFT JOIN tapdb_account_daily a ON m.platform_id = 'taptap'
      AND a.game_id = m.game_id AND a.stat_date = m.stat_date AND ${currentTapDbApp('a')}
    UNION ALL SELECT NULL, a.game_id, 'taptap', a.stat_date, a.is_final, NULL, a.dau,
      CASE WHEN a.is_final = 0 THEN a.estimated_dau END,
      NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'taptap_tapdb_account', a.sampled_at, 'taptap_tapdb_account', a.is_final
      FROM tapdb_account_daily a WHERE ${currentTapDbApp('a')} AND NOT EXISTS(SELECT 1 FROM daily_metrics m
        WHERE m.game_id = a.game_id AND m.platform_id = 'taptap' AND m.stat_date = a.stat_date)` : ''})`
}

export function reportedHourlyMetrics(db: DatabaseSync) {
  const available = hasTapDbTable(db, 'hourly')
  const dau = available ? 'a.dau' : 'NULL'
  const forecast = available ? 'a.estimated_dau' : 'NULL'
  const accountSample = available ? 'a.sampled_at' : 'NULL'
  const onlyVerified = `m.platform_id = 'taptap' AND NOT (${syntheticDemo('m.game_id')})`
  return `(SELECT m.game_id, m.platform_id, m.hour_start, m.sampled_at, m.stat_date,
    m.impressions, CASE WHEN ${onlyVerified} THEN ${dau} ELSE m.dau END AS dau,
    CASE WHEN ${onlyVerified} THEN ${forecast} ELSE m.estimated_dau END AS estimated_dau,
    m.d1_retention, m.rating, m.avg_playtime_sec, m.extra_metrics_json, ${accountSample} AS dau_sampled_at
    FROM hourly_metrics m ${available ? `LEFT JOIN tapdb_account_hourly a ON m.platform_id = 'taptap'
      AND a.game_id = m.game_id AND a.hour_start = m.hour_start AND a.stat_date = m.stat_date AND ${currentTapDbApp('a')}
    UNION ALL SELECT a.game_id, 'taptap', a.hour_start, a.sampled_at, a.stat_date,
      NULL, a.dau, a.estimated_dau, NULL, NULL, NULL, NULL, a.sampled_at FROM tapdb_account_hourly a
      WHERE ${currentTapDbApp('a')} AND NOT EXISTS(SELECT 1 FROM hourly_metrics m WHERE m.game_id = a.game_id
        AND m.platform_id = 'taptap' AND m.hour_start = a.hour_start AND m.stat_date = a.stat_date)` : ''})`
}
