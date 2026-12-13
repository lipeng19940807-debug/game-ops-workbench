import type { TapPositionReading, TapPositionView } from '../shared/model.js'

export interface PositionProjectionRow {
  game_id: string
  platform_id: string
  stat_date: string
  impressions: number | null
  extra_metrics_json: string | null
  tap_position?: TapPositionReading
  legacy_position?: { impressions: number | null; click_rate: number | null }
}

function extraPositionFields(raw: string | null): Record<string, unknown> {
  if (!raw) return {}
  try {
    const value = JSON.parse(raw)
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  } catch { return {} }
}

function findLegacy(row: PositionProjectionRow) {
  const oldRate = extraPositionFields(row.extra_metrics_json).click_rate
  const click_rate = typeof oldRate === 'number' && Number.isFinite(oldRate) && oldRate >= 0 ? oldRate : null
  return row.impressions != null || click_rate != null ? { impressions: row.impressions, click_rate } : undefined
}

export function legacyTapPositionView(rows: PositionProjectionRow[]): TapPositionView['legacy'] {
  const legacy = rows.flatMap(row => row.legacy_position ? [row.legacy_position] : [])
  if (!legacy.length) return
  const impressions = legacy.map(row => row.impressions).filter((n): n is number => n != null)
  return { days: legacy.length, impressions: impressions.length ? impressions.reduce((sum, n) => sum + n, 0) : null,
    click_rate: legacy.length === 1 ? legacy[0].click_rate : null }
}

export function projectTapPosition<T extends PositionProjectionRow>(
  rows: T[], values: TapPositionReading[], synthetic: ReadonlySet<string>,
  makeRow: (position: TapPositionReading) => T,
): T[] {
  const key = (row: { game_id: string; stat_date: string }) => JSON.stringify([row.game_id, row.stat_date])
  const positions = new Map(values.map(value => [key(value), value]))
  const updated = rows.map(row => {
    if (row.platform_id !== 'taptap' || synthetic.has(row.game_id)) return row
    const id = key(row)
    const position = positions.get(id)
    positions.delete(id)
    const old = findLegacy(row)
    const extras = extraPositionFields(row.extra_metrics_json)
    extras.click_rate = position?.ctr ?? null
    extras.position_clicks = position?.clicks ?? null
    return { ...row, impressions: position?.impressions ?? null,
      extra_metrics_json: JSON.stringify(extras), ...(position && { tap_position: position }),
      ...(old && { legacy_position: old }) }
  })
  return [...updated, ...[...positions.values()].map(makeRow)].sort((a, b) => a.stat_date.localeCompare(b.stat_date))
}
