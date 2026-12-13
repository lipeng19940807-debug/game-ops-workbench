import { useEffect, useRef, useState } from 'react'
import type { ItchMetricKey, PlaygamaMetricKey, ReleaseMarker, TapTapMetricKey, ToyMetricKey, VideoMetricKey, TrendSeries } from '../../shared/model'
import { itchMetricKeys, itchMetricLabels, playgamaMetricKeys, playgamaMetricLabels, tapTapMetricKeys, tapTapMetricLabels, toyMetricKeys, toyMetricLabels, videoMetricKeys, videoMetricLabels } from '../../shared/model'
import { douyinCardLabels, douyinCardMetricKeys, douyinCardPlatform, douyinCardUnit, type DouyinCardMetricKey } from '../../shared/douyin-interest-card'
import { decimal, Panel, Select } from './ui'

const commonIndicators = {
  dau: '日活跃', impressions: '曝光', revenue_cny: '收益', d1_retention: '次日留存',
} as const
const indicators = { ...douyinCardLabels, ...commonIndicators, ...itchMetricLabels, ...playgamaMetricLabels, ...tapTapMetricLabels, ...toyMetricLabels, ...videoMetricLabels,
  click_rate: '点击率', mini_app_start_rate: '官方小游戏启动率', active_exposure_rate: '活跃/曝光转化率' }
type Indicator = DouyinCardMetricKey | keyof typeof commonIndicators | ItchMetricKey | PlaygamaMetricKey | TapTapMetricKey | ToyMetricKey | VideoMetricKey
const commonKeys = Object.keys(commonIndicators) as (keyof typeof commonIndicators)[]

const colors = ['#145cff', '#087f5b', '#7b48cc', '#af600c', '#c72f6f', '#168196', '#665c00', '#bc3d31']
const top = 45
const bottom = 238
const axisFormat = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 })
const hourFormat = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Shanghai' })
export const hourLabel = (date: string) => hourFormat.format(new Date(date))
const formatPoint = (value: number | null, metric: Indicator, compact = false) => value === null ? '—'
  : (metric === 'revenue_cny' ? '¥' : '') + (compact ? axisFormat : decimal).format(value) +
    (douyinCardUnit(metric) === 'second' ? ' 秒' : '') +
    (douyinCardUnit(metric) === 'ratio' || metric === 'd1_retention' || metric === 'click_rate' || metric === 'mini_app_start_rate' || metric === 'active_exposure_rate' ? '%' : '')

export function TrendChart({ dates, series, markers = [], platform, hourly = false, compare }: {
  dates: string[]; series: TrendSeries[]; markers?: ReleaseMarker[]; platform?: string; hourly?: boolean
  compare?: { enabled: boolean; onToggle: () => void; yesterday: TrendSeries[]; pairedToday?: TrendSeries[] }
}) {
  const [platformFilter, setPlatformFilter] = useState('all')
  const canFilter = hourly && series.length > 1
  const activePlatform = canFilter ? series.find(line => line.id === platformFilter) : undefined
  const scopedSeries = activePlatform ? [activePlatform] : series
  const toy = platform === 'bilibili-toy'
  const video = platform === 'bilibili-video'
  const gameHasItch = platform === undefined && scopedSeries.some(line => line.id === 'itch')
  const gameHasVideo = platform === undefined && scopedSeries.some(line => line.id === 'bilibili-video')
  const gameHasToy = platform === undefined && scopedSeries.some(line => line.id === 'bilibili-toy')
  const gameHasDouyin = !hourly && platform === undefined && scopedSeries.some(line => line.id === douyinCardPlatform)
  const hasTapRates = platform === 'taptap' || platform === undefined && scopedSeries.some(line => line.id === 'taptap')
  const keys: readonly Indicator[] = hourly ? [
    ...(scopedSeries.some(line => !['playgama-sandbox', 'itch', 'bilibili-toy', 'bilibili-video'].includes(line.id)) ? commonKeys : []),
    ...(scopedSeries.some(line => line.id === 'playgama-sandbox') ? playgamaMetricKeys : []),
    ...(scopedSeries.some(line => line.id === 'itch') ? itchMetricKeys : []),
    ...(scopedSeries.some(line => line.id === 'taptap') ? tapTapMetricKeys : []),
    ...(gameHasToy ? toyMetricKeys : []),
    ...(gameHasVideo ? videoMetricKeys : []),
  ] : platform === douyinCardPlatform ? douyinCardMetricKeys : platform === 'playgama-sandbox' ? playgamaMetricKeys : platform === 'itch' ? itchMetricKeys : toy ? toyMetricKeys
    : video ? videoMetricKeys : [...commonKeys, ...(hasTapRates ? ['click_rate','active_exposure_rate','mini_app_start_rate'] as const : []),
      ...(gameHasToy ? toyMetricKeys : []), ...(gameHasVideo ? videoMetricKeys : []),
      ...(gameHasItch ? itchMetricKeys : []), ...(gameHasDouyin ? douyinCardMetricKeys : [])]
  const [selected, setMetric] = useState<Indicator>(keys[0] ?? 'dau')
  const metric = keys.includes(selected) ? selected : keys[0] ?? 'dau'
  const position = metric === 'impressions' || metric === 'position_clicks' || metric === 'click_rate'
  const conversion = metric === 'mini_app_start_rate'
  const activeExposure = metric === 'active_exposure_rate'
  const tapPositionLine = (id: string) => position && (id === 'taptap' || platform === 'taptap')
  const [active, setActive] = useState<string | null>(null)
  const frame = useRef<HTMLDivElement>(null)
  const [frameWidth, setFrameWidth] = useState(1000)
  const narrow = hourly && frameWidth < 545
  const width = narrow ? Math.max(280, frameWidth) : 1000
  const left = narrow ? 42 : 72
  const right = width - (narrow ? 22 : 40)
  const activeIndex = active === null ? -1 : dates.indexOf(active)
  const pairedVideo = compare?.enabled && Object.hasOwn(videoMetricLabels, metric)
    ? compare.pairedToday?.find(line => line.id === 'bilibili-video' && line.points.some(point => point[metric] != null)) : undefined
  const todayLines = series.map((line, index) => ({
    ...(pairedVideo?.id === line.id ? pairedVideo : line), past: false, color: colors[index % colors.length],
  }))
    .filter(line => !activePlatform || line.id === activePlatform.id)
    .filter(line => !hasTapRates || !['click_rate','position_clicks','mini_app_start_rate','active_exposure_rate'].includes(metric) || line.id === 'taptap' || platform === 'taptap')
    .filter(line => !gameHasVideo || !Object.hasOwn(videoMetricLabels, metric) || line.id === 'bilibili-video')
    .filter(line => !gameHasToy || !Object.hasOwn(toyMetricLabels, metric) || line.id === 'bilibili-toy')
    .filter(line => !gameHasDouyin || !douyinCardUnit(metric) || line.id === douyinCardPlatform)
    .filter(line => !gameHasItch || !Object.hasOwn(itchMetricLabels, metric) || line.id === 'itch')
  const sampleTime = (id: string, point?: TrendSeries['points'][number]) =>
    conversion ? point?.mini_conversion_sampled_at : activeExposure ? point?.active_exposure?.sampled_at : tapPositionLine(id) ? point?.position_sampled_at
      : id === 'taptap' && metric === 'dau' ? point?.dau_sampled_at : point?.sampled_at
  const yesterdayLines = compare?.enabled && !conversion ? todayLines.flatMap(line => {
    const lastHour = line.points.findLastIndex(point => sampleTime(line.id, point))
    const samples = compare.yesterday.find(prior => prior.id === line.id)?.points.slice(0, lastHour + 1) ?? []
    const points = activeExposure ? samples.map((point, index) => point[metric] != null && line.points[index]?.[metric] != null &&
      point.tap_position_coverage && point.tap_position_coverage === line.points[index]?.tap_position_coverage
      ? point : { ...point, active_exposure_rate: null, active_exposure: undefined }) : tapPositionLine(line.id) ? samples.map((point, index) =>
      point.tap_position_coverage && point.tap_position_coverage === line.points[index]?.tap_position_coverage &&
        line.points[index]?.[metric] != null ? point : { ...point, [metric]: null, position_sampled_at: undefined }) : samples
    return points.some(point => sampleTime(line.id, point)) ? [{ ...line, points, past: true }] : []
  }) : []
  const plotted = [...todayLines, ...yesterdayLines]
  const hasComparison = yesterdayLines.some(line => line.points.some((point, index) =>
    point[metric] != null && todayLines.find(current => current.id === line.id)?.points[index]?.[metric] != null))
  const values = plotted.flatMap(line => line.points.flatMap(point => point[metric] ?? []))
  const extent = Math.max(...values.map(Math.abs), 1)
  const magnitude = 10 ** Math.floor(Math.log10(extent / 4))
  const step = Math.ceil(extent / 4 / magnitude) * magnitude
  const min = values.some(value => value < 0) ? Math.floor(Math.min(...values) / step) * step : 0
  const max = Math.max(step, Math.ceil(Math.max(...values, 0) / step) * step)
  const y = (value: number) => bottom - (value - min) / (max - min) * (bottom - top)
  const x = (index: number) => dates.length < 2 ? (left + right) / 2 : left + index * (right - left) / (dates.length - 1)
  const ticks = Array.from({ length: 5 }, (_, index) => min + index * (max - min) / 4)
  const markerDates = dates.flatMap((date, index) => {
    const releases = markers.filter(marker => marker.released_date === date)
    return releases.length ? [{ index, date, releases }] : []
  })
  const hasChart = values.length > 0 || markers.length > 0
  useEffect(() => {
    if (!hourly || !hasChart || !frame.current) return
    const observer = new ResizeObserver(([entry]) => setFrameWidth(entry.contentRect.width))
    observer.observe(frame.current)
    return () => observer.disconnect()
  }, [hourly, hasChart])
  const partialIndex = hourly ? dates.findLastIndex((_, index) => todayLines.some(line => line.points[index]?.[metric] != null))
    : dates.findIndex((_, index) => series.some(line => line.points[index].is_partial))
  const labelEvery = hourly ? (narrow ? 6 : 4) : Math.ceil(dates.length / 8)
  const column = (right - left) / Math.max(1, dates.length - 1)
  function lineLabel(line: typeof plotted[number]) {
    return line.name + (yesterdayLines.length ? line.past ? ' · 昨日' : ' · 今日' : '')
  }
  function sampleLabel(line: typeof plotted[number], index: number) {
    const point = line.points[index]
    const name = lineLabel(line)
    const sampledAt = sampleTime(line.id, point)
    const side = tapPositionLine(line.id) && point?.tap_position_complete === false && point[metric] != null ? ' · 部分数据' : ''
    if (!hourly || !sampledAt) return name + side
    const day = line.id === 'playgama-sandbox' ? ' · ' + point?.stat_date + ' UTC' : ''
    return name + ' · ' + hourLabel(sampledAt) + side + day
  }
  return <Panel title={hourly ? '今日小时趋势' : '每日指标趋势'} action={keys.length > 0 && <div className={'trend-actions' + (canFilter ? ' trend-actions--hourly' : '')}>
    {(canFilter || compare) && <div className="trend-toolbar">
      {canFilter && <label className="trend-platform-filter">平台
        <Select value={activePlatform?.id ?? 'all'}
          options={[{ value: 'all', label: '全部平台' }, ...series.map(({ id, name }) => ({ value: id, label: name }))]}
          onChange={event => { setPlatformFilter(event.target.value); setActive(null) }} />
      </label>}
      {compare && <button type="button" className="rank-compare" aria-pressed={compare.enabled} onClick={compare.onToggle}>
        昨日同时段 <span aria-hidden="true" className="rank-switch" />
      </button>}
    </div>}
    <div className="segmented trend-options" role="group" aria-label="趋势指标">
      {keys.map(key => <button key={key} type="button" aria-pressed={metric === key} onClick={() => { setMetric(key); setActive(null) }}>{indicators[key]}</button>)}
    </div>
  </div>}>
    {hourly && <p className="panel-note">{conversion ? '只显示当天已核实的 TapTap 官方小游戏启动率，不沿用昨日值'
      : activeExposure ? '活跃账号 ÷ 曝光 · 北京时间 · 只计算同小时的可核对样本'
      : metric === 'click_rate' ? '总点击 ÷ 总曝光 · 北京时间 · 只在覆盖完整时计算'
      : Object.hasOwn(toyMetricLabels, metric) || Object.hasOwn(videoMetricLabels, metric) ||
      Object.hasOwn(itchMetricLabels, metric)
      ? '各时点显示当天零点时段以来的新增 · 北京时间'
      : '每小时采样，计数显示平台累计值 · 北京时间'}
      {compare?.enabled && !conversion && (hasComparison ? ' · 按同一小时对齐' : ' · 暂无可对比的昨日同小时读数')}
      {position && scopedSeries.some(line => line.id === 'taptap') && ' · TapTap 只比较同小时、同覆盖的已测样本'}
      {pairedVideo && ' · 两条线只含同一小时均有效的稿件'}
    </p>}
    {!hourly && Object.hasOwn(toyMetricLabels, metric) && <p className="panel-note">每天从零点时段首个样本算起 · 北京时间</p>}
    {!hourly && (Object.hasOwn(videoMetricLabels, metric) || Object.hasOwn(itchMetricLabels, metric)) &&
      <p className="panel-note">每日新增截至该日最新采样 · 北京时间</p>}
    {!hourly && hasTapRates && metric === 'click_rate' && <p className="panel-note">每天的总点击 ÷ 总曝光 · 缺数不连线</p>}
    {!hourly && hasTapRates && activeExposure && <p className="panel-note">每天的活跃账号 ÷ 曝光 · 缺数不连线</p>}
    {!hourly && hasTapRates && conversion && <p className="panel-note">TapTap 官方单游戏日值 · 不跨游戏或日期平均</p>}
    {!hasChart ? <p className="empty" role="status">{hourly ? (activePlatform ? activePlatform.name + ' · ' : '') + '今天暂无' + (keys.length ? indicators[metric] : '') + '小时采样' : '当前区间暂无' + indicators[metric] + '数据'}</p> : <div className="chart-scroll">
      <div className={'chart-frame' + (hourly ? ' hourly-chart' : '')} ref={frame}>
        <svg viewBox={`0 0 ${width} 270`} aria-label={indicators[metric] + '趋势图'} role="group">
          {partialIndex >= 0 && <g className="partial-date" aria-hidden="true">
            <rect x={x(partialIndex) - 13} y={top} width={26} height={bottom - top} rx={3} />
            <text x={x(partialIndex)} y={top - 5} textAnchor="middle">{hourly ? '最新采样' : '实时'}</text>
          </g>}
          {ticks.map(tick => <g key={tick} aria-hidden="true">
            <line x1={left} x2={right} y1={y(tick)} y2={y(tick)} className="chart-gridline" />
            <text x={left - 10} y={y(tick) + 4} textAnchor="end">{formatPoint(tick, metric, true)}</text>
          </g>)}
          {dates.map((date, index) => (index % labelEvery === 0 && index < dates.length - labelEvery / 2 || index === dates.length - 1)
            && <text key={date} x={x(index)} y={bottom + 21} textAnchor="middle">{hourly ? hourLabel(date) : date.slice(5)}</text>)}
          {markerDates.map(({ index, date, releases }, markerIndex) => <g key={date} className="release-line" aria-hidden="true">
            <line x1={x(index)} x2={x(index)} y1={top} y2={bottom} />
            <text x={Math.max(left + 18, Math.min(right - 18, x(index)))} y={17 + markerIndex % 2 * 17} textAnchor="middle">
              {releases[0].version_code}{releases.length > 1 ? ' +' + (releases.length - 1) : ''}
            </text>
          </g>)}
          {plotted.map(line => {
            const path = line.points.map((point, index) => {
              const value = point[metric]
              if (value == null) return ''
              const previous = line.points[index - 1]
              const command = previous?.[metric] != null && (!hourly || previous.stat_date === point.stat_date) &&
                (!tapPositionLine(line.id) || previous.tap_position_coverage === point.tap_position_coverage) ? 'L' : 'M'
              return `${command}${x(index)} ${y(value)}`
            }).join(' ')
            return <g key={line.id + ':' + line.past} aria-hidden="true" opacity={line.past ? .65 : 1}>
              <path d={path} fill="none" stroke={line.color} strokeWidth="2.5" strokeLinejoin="round" strokeDasharray={line.past ? '6 5' : undefined} />
              {line.points.map((point, index) => {
                const value = point[metric]
                return value == null ? null : <circle key={point.date} cx={x(index)} cy={y(value)}
                  r={activeIndex === index ? 4.5 : 2.5} fill={line.past ? '#fff' : line.color} strokeWidth="1.7" stroke={line.color} />
              })}
            </g>
          })}
          {activeIndex >= 0 && <line aria-hidden="true" x1={x(activeIndex)} x2={x(activeIndex)} y1={top} y2={bottom} className="chart-cursor" />}
          {dates.map((date, index) => {
            const releaseNames = markers.filter(marker => marker.released_date === date).map(marker => marker.version_code).join('、')
            const hasPoint = plotted.some(line => line.points[index]?.[metric] != null)
            return <rect key={date} className="chart-hit" x={x(index) - column / 2} y={0} width={column} height={bottom + 12}
              tabIndex={!hourly || hasPoint ? 0 : -1} aria-label={[hourly ? hourLabel(date) : date, index === partialIndex && (hourly ? '最新采样' : '含未完结数据'), releaseNames, ...plotted.map(line => sampleLabel(line, index) + ' ' + formatPoint(line.points[index]?.[metric] ?? null, metric))].filter(Boolean).join('，')}
              onPointerEnter={event => { if (event.pointerType === 'mouse') setActive(date) }}
              onPointerLeave={event => { if (event.pointerType === 'mouse') setActive(null) }}
              onPointerDown={event => { if (event.pointerType === 'touch') setActive(date) }}
              onFocus={() => setActive(date)} onBlur={() => setActive(null)}
              onClick={() => setActive(date)} />
          })}
        </svg>
        {activeIndex >= 0 && <div className="chart-tooltip" style={{ left: hourly
          ? `clamp(8px, ${x(activeIndex) / width * 100 + 2}%, calc(100% - 170px))`
          : Math.min(74, Math.max(6, x(activeIndex) / width * 100 + 2)) + '%' }}>
          <strong>{hourly ? hourLabel(dates[activeIndex]) : active}{activeIndex === partialIndex && (hourly ? ' · 最新采样' : ' · 实时')}</strong>
          {plotted.map(line => <div key={line.id + ':' + line.past} className="chart-tooltip-row"><i className={line.past ? 'prior-sample' : ''} style={{ color: line.color }} />
            <span>{sampleLabel(line, activeIndex)}</span><b>{formatPoint(line.points[activeIndex]?.[metric] ?? null, metric)}</b>
          </div>)}
          {markers.filter(marker => marker.released_date === active).map(marker => <div key={marker.version_code} className="chart-tooltip-release">
            {marker.version_code} 发布{marker.title && ' · ' + marker.title}
          </div>)}
        </div>}
      </div>
    </div>}
    {!!(series.length || markers.length) && <div className="chart-legend">
      {plotted.map(line => <span key={line.id + ':' + line.past}><i className={line.past ? 'prior-sample' : ''} style={{ color: line.color }} />{lineLabel(line)}</span>)}
      {!!markers.length && <span className="release-legend"><i />版本发布</span>}
    </div>}
    {!!markers.length && <ul className="release-list">
      {markers.map(marker => <li key={marker.version_code}><span className="badge violet">{marker.version_code}</span>
        <time dateTime={marker.released_date}>{marker.released_date}</time>{marker.title && <span>{marker.title}</span>}
      </li>)}
    </ul>}
  </Panel>
}
