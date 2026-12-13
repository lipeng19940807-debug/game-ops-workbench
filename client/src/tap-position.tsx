import type { TapActiveExposureView, TapPositionView } from '../../shared/model'
import { decimal, number } from './ui'
import { hourLabel } from './trend'

export const positionNumber = (value: number | null) => value === null ? '—' : number.format(value)
export const positionCtr = (value: number | null) => value === null ? '—' : decimal.format(value) + '%'

export const positionIsPartial = (value: TapPositionView) => value.measured > 0 && value.complete < value.expected
export const conversionDefinition = '官方小游戏启动率 = 成功启动小游戏的用户数 ÷ 点击小游戏启动按钮的用户数。'
export const activeExposureDefinition = '活跃/曝光转化率 = 实测活跃账号 ÷ 曝光。只用两项都可核对的样本。'

export function ActiveExposureReadout({ value, summary = false, multiDay = false, noteOnly = false }: {
  value?: TapActiveExposureView; summary?: boolean; multiDay?: boolean; noteOnly?: boolean
}) {
  const aligned = value?.active != null && value.impressions != null
  const unit = multiDay ? summary ? '款日' : '天' : '款'
  return <>
    {!noteOnly && <span className="rank-current">{positionCtr(value?.rate ?? null)}</span>}
    {aligned && <small className="tap-active-pair">{positionNumber(value.active)} ÷ {positionNumber(value.impressions)}</small>}
    {value?.impressions === 0 ? <small className="tap-active-pair">曝光为 0</small>
      : !aligned && (!summary || !value) ? <small className="tap-active-pair">暂无同口径读数</small> : null}
    {(summary || multiDay) && value && <small className="tap-active-pair">{value.matched}/{value.expected} {unit}配对
      {value.matched < value.expected && ' · 部分数据'}</small>}
  </>
}

export function PositionTotals({ value, multiDay = false }: { value: TapPositionView; multiDay?: boolean }) {
  const unit = multiDay ? '款日' : '款'
  return <>
    <span>{positionNumber(value.impressions)} / {positionNumber(value.clicks)}</span>
    <small>{value.measured}/{value.expected} {unit}有数据{positionIsPartial(value) && ' · 部分数据'}</small>
  </>
}

export function PositionBreakdown({ value, compare = false, inline = false }: {
  value?: TapPositionView; compare?: boolean; inline?: boolean
}) {
  if (!value) return compare ? <span className="tap-position-quiet">暂无同口径读数</span> : null
  const hasLegacy = value.legacy && value.legacy.days > 0
  return <div className={inline ? 'tap-position-inline' : 'tap-position-breakdown'}>
    {positionIsPartial(value) && <span className="badge amber">部分数据</span>}
    {value.reading && <span>{value.reading.stat_date} · {hourLabel(value.reading.sampled_at)} 采样</span>}
    {!value.reading && value.measured > 0 && <span>{value.measured}/{value.expected} 天有读数</span>}
    {compare && !value.comparison && <span>暂无同小时、同覆盖的昨日读数</span>}
    {hasLegacy && !value.measured && <span title="仅保留原记录，不参与合计或对比">旧档覆盖未核
      {value.legacy!.days > 1 ? ' · ' + value.legacy!.days + ' 天' : ''} · 曝光 {positionNumber(value.legacy!.impressions)}</span>}
  </div>
}
