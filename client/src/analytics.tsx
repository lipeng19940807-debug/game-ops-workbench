import { Fragment, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import type {
  AnalyticsPeriod, AnalyticsRange, ArkMetricKey, CounterMetricKey, Game, GameAnalytics, GameAnalyticsRange, ItchMetricKey, KpiEvaluation, KpiStatus, MetricKey, MetricSummary,
  Platform, PlatformAnalytics, PlatformAnalyticsRange, PlatformAssessment, PlaygamaMetricKey, TapTapMetricKey, ToyMetricKey, VideoMetricKey, VideoSample,
} from '../../shared/model'
import { arkDailyKeys, arkMetricLabels, arkMoneyKeys, gameAnalyticsRanges, itchMetricKeys, itchMetricLabels, metricKeys, metricLabels, playgamaMetricKeys, playgamaMetricLabels, tapTapMetricKeys, tapTapMetricLabels, toyMetricKeys, toyMetricLabels, videoMetricKeys, videoMetricLabels } from '../../shared/model'
import { douyinCardDataNote, douyinCardLabels, douyinCardMetricKeys, douyinCardPlatform, douyinCardTotals, douyinCardUnit, type DouyinCardMetricKey } from '../../shared/douyin-interest-card'
import { query, useData } from './api'
import { summarizeRankingMetric } from '../../shared/ranking-summary'
import { decimal, Header, number, Panel, Result, Select, Table } from './ui'
import { sortTableRows, type TableSort } from './table-sort'
import { hourLabel, TrendChart } from './trend'
import { OperationsActions, OperationsStatus, type Operations } from './operations'
import { ActiveExposureReadout, activeExposureDefinition, conversionDefinition, PositionBreakdown, PositionTotals, positionCtr, positionIsPartial, positionNumber } from './tap-position'

const rangeLabels: Record<AnalyticsRange, string> = { today: '今日实时', yesterday: '昨日', '7d': '近 7 天', '30d': '近 30 天' }
export const kpiLabels = { pass: '达标', warning: '接近标准', fail: '未达标', unavailable: '暂无数据' }
const tones = { pass: 'green', warning: 'amber', fail: 'red', unavailable: 'slate' }
const statuses = ['pass', 'warning', 'fail', 'unavailable'] as const
type RankMetric = DouyinCardMetricKey | MetricKey | ArkMetricKey | ItchMetricKey | PlaygamaMetricKey | TapTapMetricKey | ToyMetricKey | VideoMetricKey
const rankLabels = { ...douyinCardLabels, ...metricLabels, ...arkMetricLabels, ...itchMetricLabels, ...playgamaMetricLabels, ...tapTapMetricLabels, ...toyMetricLabels, ...videoMetricLabels }
const isDailyCounter = (key: RankMetric) => Object.hasOwn(itchMetricLabels, key) || Object.hasOwn(videoMetricLabels, key)
const douyinKeys = (days: number) => days === 1 ? douyinCardMetricKeys : douyinCardTotals
const arkKeys = (days: number) => ['dau', 'revenue', ...arkMoneyKeys, ...(days === 1 ? arkDailyKeys : [])] as const
const arpu = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 5 })

export function formatMetric(key: RankMetric, value: number | null, currency = 'CNY') {
  if (value === null) return '—'
  if (key === 'revenue' || arkMoneyKeys.some(field => field === key)) return new Intl.NumberFormat('zh-CN', { style: 'currency', currency }).format(value)
  if (key === 'ark_ad_arpu' || key === 'ark_iap_arpu') return arpu.format(value)
  if (key === 'avg_playtime_sec') {
    const seconds = Math.round(value)
    return `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`
  }
  if (douyinCardUnit(key) === 'second') return decimal.format(value) + ' 秒'
  return decimal.format(value) + (douyinCardUnit(key) === 'ratio' || key === 'd1_retention' || key === 'click_rate' || key === 'mini_app_start_rate' || key === 'active_exposure_rate' ? '%' : '')
}

export function PeriodLabel({ start_date, end_date, range, utc, completeDays }: AnalyticsPeriod<PlatformAnalyticsRange> & { utc?: boolean; completeDays?: boolean }) {
  const historical = range === 'yesterday' || range === 'day-before-yesterday'
  return <p className="period-label">{start_date === end_date ? start_date : `${start_date} 至 ${end_date}`}
    {utc ? ' · UTC' : historical || completeDays ? ' · 北京时间' : ''}
    {!historical && !completeDays && ' · 含今日快照'}</p>
}

export function RangePicker<R extends AnalyticsRange>({ value, options, onChange }: { value: R; options: readonly R[]; onChange: (value: R) => void }) {
  return <div className="segmented range-picker" role="group" aria-label="时间范围">
    {options.map(key => <button type="button" key={key} aria-pressed={key === value} onClick={() => onChange(key)}>{rangeLabels[key]}</button>)}
  </div>
}
export const allRanges = ['today', 'yesterday', '7d', '30d'] as const

export function KpiBadge({ status, count }: { status: KpiStatus | 'unavailable'; count?: number }) {
  return <span className={'badge ' + tones[status]}>{kpiLabels[status]}{count === undefined ? '' : ' ' + count}</span>
}

function KpiProgress({ rule }: { rule: KpiEvaluation }) {
  const suffix = rule.unit ?? ''
  const current = rule.current_value === null ? '—' : decimal.format(rule.current_value) + suffix
  return <li className="kpi-progress">
    <div className="kpi-line"><strong>{rule.metric_label}</strong><KpiBadge status={rule.status ?? 'unavailable'} /></div>
    <div className="kpi-line"><span title={rule.stat_date ?? undefined}>{current} / {rule.operator} {decimal.format(rule.target_value)}{suffix}</span>
      {rule.progress_percent !== null && <strong>{rule.progress_percent}%</strong>}
    </div>
    {rule.progress_percent !== null && <progress className={tones[rule.status ?? 'unavailable']}
      value={rule.progress_percent} max={100} aria-label={rule.metric_label + '达成进度'} />}
    {(rule.warning_value !== null || rule.description) && <small>
      {rule.warning_value !== null && `预警线 ${decimal.format(rule.warning_value)}${suffix}`}
      {rule.warning_value !== null && rule.description && ' · '}{rule.description}
    </small>}
  </li>
}

function ScoreSummary({ assessments }: { assessments: PlatformAssessment[] }) {
  const counts = statuses.map(status => ({ status, count: assessments.reduce((sum, row) => sum + row.kpi_summary[status], 0) }))
  return <>{counts.some(({ count }) => count > 0) ? counts.map(({ status, count }) => count > 0 &&
    <KpiBadge key={status} status={status} count={count} />) : <span className="badge slate">未配置考核</span>}</>
}

function dayChange(key: RankMetric, current: number, previous: number, currency: string) {
  const difference = current - previous
  const sign = difference > 0 ? '+' : difference < 0 ? '−' : ''
  const arrow = difference > 0 ? '▲ ' : difference < 0 ? '▼ ' : ''
  const magnitude = Math.abs(difference)
  let amount: string
  if (douyinCardUnit(key) === 'ratio' || key === 'd1_retention' || key === 'click_rate' || key === 'active_exposure_rate') amount = decimal.format(magnitude) + ' 个百分点'
  else if (key === 'rating') amount = decimal.format(magnitude) + ' 分'
  else if (previous === 0 && (difference !== 0 || isDailyCounter(key) || key === 'impressions' || key === 'position_clicks')) {
    amount = formatMetric(key, magnitude, currency)
  }
  else amount = decimal.format(previous === 0 ? 0 : magnitude / previous * 100) + '%'
  return { label: arrow + sign + amount, tone: difference > 0 ? 'gain' : difference < 0 ? 'loss' : 'even' }
}

function ComparedMetric({ metric, current, previous, currency, label }: {
  metric: RankMetric; current: number | null; previous: number | null; currency: string; label: string
}) {
  const change = current !== null && previous !== null ? dayChange(metric, current, previous, currency) : null
  return <div className="rank-yesterday">
    <span>{label} {formatMetric(metric, previous, currency)}</span>
    {change && <span className={'rank-change ' + change.tone}>{change.label}</span>}
  </div>
}

const rankingField = (key: RankMetric, platform: string) => key === 'revenue' && platform === 'all' ? 'revenue_cny' : key

function SummaryCell({ metric, stats, rowCount, showCurrency = false }: {
  metric: RankMetric; stats: ReturnType<typeof summarizeRankingMetric>; rowCount: number; showCurrency?: boolean
}) {
  if (!stats) return <td title="此指标不直接求和">—</td>
  const sub = [showCurrency && stats.total !== null ? '人民币' : '',
    stats.reported < rowCount ? `${number.format(stats.reported)}/${number.format(rowCount)} 有数据` : ''].filter(Boolean).join(' · ')
  return <td><span>{formatMetric(metric, stats.total)}</span>{sub && <small>{sub}</small>}</td>
}

function PlatformRank({ data, platform, comparison, compare, toggleCompare, selectedSort, onSort }: {
  data: PlatformAnalytics; platform: string; comparison: { data?: PlatformAnalytics; error?: string };
  compare: boolean; toggleCompare: () => void
  selectedSort?: TableSort; onSort: (sort: TableSort) => void
}) {
  const [expanded, setExpanded] = useState<string[]>([])
  const itch = platform === 'itch'
  const playgama = platform === 'playgama-sandbox'
  const toy = platform === 'bilibili-toy'
  const video = platform === 'bilibili-video'
  const ark = platform === '233'
  const douyin = platform === douyinCardPlatform
  const tapTap = platform === 'taptap'
  const keys: readonly RankMetric[] = douyin ? douyinKeys(data.dates.length) : ark ? arkKeys(data.dates.length) : playgama ? playgamaMetricKeys : itch ? itchMetricKeys
    : toy ? toyMetricKeys : video ? videoMetricKeys : tapTap ? ['impressions', 'click_rate', 'active_exposure_rate', ...metricKeys.filter(k => k !== 'impressions')] : metricKeys
  const defaultKey = douyin ? 'douyin_show_cnt' : playgama ? 'sandbox_30s_sessions_utc' : itch ? 'itch_daily_views' : toy ? 'toy_daily_plays' : video ? 'video_daily_views' : 'dau'
  const sortedKey = keys.find(key => key === selectedSort?.key) ?? defaultKey
  const sort: TableSort = { key: sortedKey, direction: selectedSort?.direction ?? 'descending' }
  const sortedField = rankingField(sortedKey, platform)
  const games = sortTableRows(data.games, sort, game => game.metrics[sortedField])
  function columnLabel(key: RankMetric) {
    if (tapTap && key === 'dau') return '活跃账号'
    if (tapTap && key === 'impressions') return '曝光 / 点击'
    if (tapTap && key === 'click_rate') return '点击率'
    if (tapTap && key === 'active_exposure_rate') return '活跃/曝光转化率'
    if (key === 'revenue' && platform === 'all') return '收益（人民币）'
    if (key === 'revenue' && ark) return '总收益'
    if (key === 'sandbox_30s_users_utc' && data.dates.length > 1) return '每日去重玩家之和'
    return rankLabels[key]
  }
  const columns = ['排名 / 游戏', ...keys.map(key => ({ label: columnLabel(key), sortKey: key })), '平台考核']
  const baseline = comparison.data
  const historical = data.range === 'yesterday'
  const toySameHour = toy && data.range === 'today'
  const counterDay = (itch || video) && (historical || data.range === 'today')
  const baselineName = historical ? '前天' : '昨日'
  const adjacent = baseline && Date.parse(data.start_date) - Date.parse(baseline.end_date) === 86_400_000
  const previous = adjacent ? new Map(baseline.games.map(game => [game.game_id, game.metrics])) : undefined
  const compareDescription = playgama ? '按 UTC 比较今日截至当前与昨日全天' : '今天截至当前，昨天为全天'
  let compareStatus = `正在读取${baselineName}数据…`
  if (comparison.error || (baseline && !adjacent)) compareStatus = `暂时无法读取${baselineName}数据`
  else if (baseline) compareStatus = historical
    ? `昨日 ${data.start_date.slice(5)} · 前天 ${baseline.start_date.slice(5)}${playgama ? ' · UTC' : ''}`
    : compareDescription
  const sortLabel = '按' + columnLabel(sortedKey) + (sort.direction === 'ascending' ? '升序' : '降序')
  if (toySameHour) compareStatus = '与昨日同小时采样比较'
  if (counterDay) compareStatus = '按相同小时的有效采样比较' + (video ? ' · 每项只比较两日均有有效读数的同一批稿件' : '')
  if (tapTap) compareStatus = historical ? '曝光、点击率和活跃/曝光转化率只比较可核对的完整统计日。'
    : '曝光、点击率和活跃/曝光转化率只与北京时间昨日同小时、同口径的读数对比。'
  const sortDetail = playgama ? '统计达到 30 秒的会话和玩家' : undefined
  return <Panel title="游戏对比排行" action={<div className="rank-actions">
    <button type="button" className="rank-compare" aria-pressed={compare} onClick={toggleCompare}>
      与{baselineName}对比 <span aria-hidden="true" className="rank-switch" />
    </button>
    <span className="muted rank-note" title={sortDetail}>{sortLabel}</span>
  </div>}>
    {tapTap && <p className="panel-note">点击率 = 总点击 ÷ 总曝光。{activeExposureDefinition} 这不是 TapTap 官方小游戏启动率。</p>}
    {douyin && <p className="panel-note">{douyinCardDataNote}</p>}
    {ark && <p className="panel-note">来自 233 官方商业化数据，按页面标注的统计日入库。{data.dates.length > 1 && ' eCPM、ARPU 和时长只在单日查看。'}</p>}
    {toy && <p className="panel-note">
      {data.dates.length > 1 ? '所选区间有数据日期的新增合计' : '从当天零点时段首个样本算起'}
      {' · 缺少基准或后续样本时留空'}
    </p>}
    {(itch || video) && <p className="panel-note">
      {data.dates.length > 1 ? '合计所选日期已有的新增量' : '北京时间 · 当日新增截至最新采样'}
      {' · 缺少零点基线、后续采样或计数回退显示为 —'}
    </p>}
    {compare && <p className="rank-comparison-note" role="status">{compareStatus}</p>}
    {games.length > 0 && <p className="panel-note rank-summary-note">合计仅统计所选区间有数据的游戏{compare && '，不含对照值'}。
      {ark ? '日活跨游戏和日期不去重，eCPM、ARPU 和时长不加总。' : playgama ? '玩家数跨游戏和日期不去重。' : !douyin && !itch && !toy && !video && '日活跨游戏、平台和日期不去重。留存、评分和平均时长不加总。'}</p>}
    <Table columns={columns} sort={{ current: sort, onChange: onSort }} empty={!games.length ? '当前平台暂无游戏' : undefined} summary={
      <tr className="rank-summary"><th scope="row">当前筛选合计<small>{number.format(games.length)} 个游戏</small></th>
        {keys.map(key => key === 'click_rate' && tapTap
          ? <td key={key}>
            {positionCtr(data.tap_position_summary?.ctr ?? null)}
            {data.tap_position_summary && positionIsPartial(data.tap_position_summary) && <small>
              {data.tap_position_summary.ctr != null ? '仅有数据且覆盖完整的样本' : '覆盖不全'}
            </small>}
          </td>
          : key === 'active_exposure_rate' && tapTap ? <td key={key}>
            <ActiveExposureReadout value={data.tap_active_exposure_summary} summary multiDay={data.dates.length > 1} />
            {compare && data.tap_active_exposure_summary?.comparison && <div className="rank-yesterday">
              <span>可比 {data.tap_active_exposure_summary.comparison.current.matched} 款 · {positionCtr(data.tap_active_exposure_summary.comparison.current.rate)}</span>
              <ComparedMetric metric={key} current={data.tap_active_exposure_summary.comparison.current.rate}
                previous={data.tap_active_exposure_summary.comparison.previous.rate} currency="CNY" label={historical ? '前天' : '昨同小时'} />
            </div>}
          </td>
          : key === 'impressions' && tapTap && data.tap_position_summary
          ? <td key={key} className="tap-position-cell"><PositionTotals value={data.tap_position_summary} multiDay={data.dates.length > 1} />
            {compare && data.tap_position_summary.comparison && <div className="rank-yesterday">
              可比 {data.tap_position_summary.comparison.comparable_games} 款
              <ComparedMetric metric="impressions" current={data.tap_position_summary.comparison.current.impressions}
                previous={data.tap_position_summary.comparison.previous.impressions} currency="CNY" label={historical ? '前天' : '昨同小时'} />
            </div>}
          </td>
          : <SummaryCell key={key} metric={key} rowCount={games.length} showCurrency={key === 'revenue' && platform !== 'all'}
            stats={summarizeRankingMetric(data.games, key === 'revenue' ? 'revenue_cny' : key, (game, field) => game.metrics[field])} />)}
        <td title="平台考核不加总">—</td>
      </tr>}>
      {games.map(({ game_id, game_name, metrics, assessments, toy_days, toy_today, toy_yesterday_same_hour, counter, tap_position, active_exposure }, index) => {
        const open = expanded.includes(game_id)
        const prior = previous?.get(game_id)
        const currency = platform === 'all' ? 'CNY' : assessments[0]?.currency ?? 'CNY'
        return <Fragment key={game_id}>
          <tr>
            <td><span className="rank-number">{index + 1}</span><a className="row-title" href={gameLink(game_id)}>{game_name}</a>
              {toy && data.dates.length > 1 && <div className="rank-yesterday">{toy_days ?? 0}/{data.dates.length} 天有新增游玩数据</div>}
              {toySameHour && toy_today?.sampled_at && <div className="rank-yesterday">
                采样 {hourLabel(toy_today.sampled_at)}
                {compare && toy_yesterday_same_hour?.sampled_at && ' / 昨日 ' + hourLabel(toy_yesterday_same_hour.sampled_at)}
              </div>}
              {counter && <div className="rank-yesterday">
                {counterDay && counter.sampled_at && <>采样 {hourLabel(counter.sampled_at)}
                  {compare && counter.comparison?.previous.sampled_at && ' / ' + baselineName + ' ' + hourLabel(counter.comparison.previous.sampled_at)} · </>}
                {!counterDay && `${counter.measured_days}/${data.dates.length} 天有数据`}
                {video && `${counterDay ? '' : ' · '}${counter.measured_units}/${counter.total_units} 稿有播放数据`}
                {compare && video && counterDay && ` · ${counter.comparison?.counts.video_daily_views ?? 0} 稿可比`}
              </div>}
            </td>
            {keys.map(key => {
              const field = rankingField(key, platform)
              const compareEstimateWithActual = !historical && key === 'estimated_dau'
              const previousField = compareEstimateWithActual ? 'dau' : field
              const value = metrics[field] ?? null
              if (tapTap && key === 'impressions') {
                const pair = compare ? tap_position?.comparison : undefined
                return <td key={key} className="tap-position-cell">
                  <span className="rank-current">{formatMetric(key, value)} / {positionNumber(tap_position?.clicks ?? null)}</span>
                  <PositionBreakdown value={tap_position} compare={compare && !historical} />
                  {pair && <>
                    {pair.current.impressions !== value && <div className="rank-yesterday">可比本日 {formatMetric('impressions', pair.current.impressions)}</div>}
                    <ComparedMetric metric="impressions" current={pair.current.impressions}
                      previous={pair.previous.impressions} currency={currency} label={historical ? '前天' : '昨同小时'} />
                  </>}
                </td>
              }
              if (tapTap && key === 'click_rate') {
                const pair = compare ? tap_position?.comparison : undefined
                return <td key={key}>
                  {positionCtr(value)}
                  {pair?.current.ctr != null && pair.previous.ctr != null && <ComparedMetric metric={key}
                    current={pair.current.ctr} previous={pair.previous.ctr} currency={currency} label={historical ? '前天' : '昨同小时'} />}
                </td>
              }
              if (tapTap && key === 'active_exposure_rate') {
                const pair = compare ? active_exposure?.comparison : undefined
                return <td key={key}>
                  <ActiveExposureReadout value={active_exposure} multiDay={data.dates.length > 1} />
                  {pair?.current.rate != null && pair.previous.rate != null && <div className="rank-yesterday">
                    {pair.current.rate !== value && <>可比本日 {positionCtr(pair.current.rate)}</>}
                    <ComparedMetric metric={key} current={pair.current.rate} previous={pair.previous.rate}
                      currency={currency} label={historical ? '前天' : '昨同小时'} />
                  </div>}
                </td>
              }
              const previousValue = toySameHour ? toy_yesterday_same_hour?.metrics[key as ToyMetricKey] ?? null
                : counterDay ? counter?.comparison?.previous.metrics[key as CounterMetricKey] ?? null : prior?.[previousField] ?? null
              const paired = counterDay ? counter?.comparison?.current.metrics[key as CounterMetricKey] ?? null : value
              const showPrior = compare && (toySameHour || counterDay || previous) &&
                !(platform === 'all' && key === 'impressions' && assessments.some(assessment => assessment.platform_id === 'taptap'))
              return <td key={key} className={key === 'estimated_dau' && metrics[key] !== null ? 'estimated-cell' : undefined}>
                <span className={showPrior ? 'rank-current' : undefined}>
                  {formatMetric(key, value, currency)}
                </span>
                {showPrior && video && counterDay && paired !== null && paired !== value &&
                  <div className="rank-yesterday">可比本日 {formatMetric(key, paired)}</div>}
                {showPrior && <ComparedMetric metric={key} current={paired}
                  previous={previousValue} currency={currency}
                  label={counterDay ? (historical ? '前天同小时' : '昨同小时')
                    : historical ? '前天' : toySameHour ? '昨同小时' : compareEstimateWithActual ? '昨实' : '昨'} />}
              </td>
            })}
            <td><button type="button" className="score-summary" aria-label={game_name + (video ? '视频与考核明细' : '考核明细')} aria-expanded={open}
              onClick={() => setExpanded(open ? expanded.filter(id => id !== game_id) : [...expanded, game_id])}>
              {video ? '展开明细' : <ScoreSummary assessments={assessments} />}<ChevronDown size={14} className={open ? 'turned' : undefined} />
            </button></td>
          </tr>
          {open && <tr className="rank-expansion"><td colSpan={columns.length}><div className="expanded-assessments">
            {assessments.map(assessment => <section key={assessment.platform_id}>
              <h3>{assessment.platform_name}</h3><Rules rules={assessment.rules} />
            </section>)}
          </div>{video && <VideoTable rows={data.videos?.filter(row => row.game_id === game_id) ?? []}
            compare={compare && counterDay} priorLabel={historical ? '前天同小时' : '昨同小时'} />}</td></tr>}
        </Fragment>
      })}
    </Table>
  </Panel>
}

function Rules({ rules }: { rules: KpiEvaluation[] }) {
  return rules.length ? <ul className="kpi-list">{rules.map(rule => <KpiProgress key={rule.id} rule={rule} />)}</ul>
    : <p className="muted">未配置考核规则</p>
}

function GamePlatforms({ data }: { data: GameAnalytics }) {
  const hours = data.trend_hours
  const [showYesterday, setShowYesterday] = useState(true)
  const yesterday = data.yesterday_hourly_trends ?? []
  return <>
    {hours ? <p className="period-label">{data.start_date} · 北京时间</p> : <PeriodLabel {...data} />}
    {data.platforms.length ? <div className="platform-grid game-platform-grid">
      {data.platforms.map(platform => {
        const id = platform.platform_id
        const counter = id === 'bilibili-video' || id === 'itch'
        const counterComparison = showYesterday ? platform.counter?.comparison : undefined
        const todayPoints = data.trends.find(line => line.id === id)?.points
        const priorPoints = yesterday.find(line => line.id === id)?.points
        const match = showYesterday && hours && priorPoints ? todayPoints?.findLastIndex((point, index) =>
          point.sampled_at && priorPoints[index]?.sampled_at && (id !== 'bilibili-toy' ||
            toyMetricKeys.some(key => point[key] != null && priorPoints[index]?.[key] != null))) ?? -1 : -1
        const current = todayPoints?.[match]
        const baseline = priorPoints?.[match]
        const accountMatch = id === 'taptap' && showYesterday && hours && priorPoints
          ? todayPoints?.findLastIndex((point, index) => point.dau_sampled_at && priorPoints[index]?.dau_sampled_at) ?? -1 : -1
        const currentAccount = todayPoints?.[accountMatch]
        const baselineAccount = priorPoints?.[accountMatch]
        const positionCompare = id === 'taptap' && showYesterday && hours ? platform.tap_position?.comparison : undefined
        const keys = id === douyinCardPlatform ? douyinKeys(data.dates.length) : id === '233' ? arkKeys(data.dates.length) : id === 'bilibili-toy' ? toyMetricKeys : id === 'bilibili-video' ? videoMetricKeys : id === 'itch' ? itchMetricKeys
          : id === 'taptap' ? [...metricKeys, ...(hours ? tapTapMetricKeys : ['position_clicks', 'click_rate', 'active_exposure_rate', 'mini_app_start_rate'] as const)]
          : !hours ? metricKeys : id === 'playgama-sandbox' ? playgamaMetricKeys : metricKeys
        return <Panel key={id} title={platform.platform_name}
        action={<div className="tags">{platform.live_version && <span className="badge slate">{platform.live_version}</span>}
          <span className="badge slate">{platform.currency}</span></div>}>
        {platform.stat_date && <p className="panel-note">统计日 {platform.stat_date} · UTC</p>}
        {id === douyinCardPlatform && <p className="panel-note">{douyinCardDataNote}</p>}
        {id === 'taptap' && <p className="panel-note">日活取 TapDB 全硬件、全分包渠道的活跃账号，不以设备数代替。
          {currentAccount?.dau_sampled_at && baselineAccount?.dau_sampled_at &&
          ` 同小时采样 · 今日 ${hourLabel(currentAccount.dau_sampled_at)} / 昨日 ${hourLabel(baselineAccount.dau_sampled_at)}`}</p>}
        {id === 'bilibili-toy' && <p className="panel-note">
          {hours ? platform.toy_today?.baseline_at && platform.toy_today?.sampled_at
            ? `今日采样 ${hourLabel(platform.toy_today.baseline_at)} 至 ${hourLabel(platform.toy_today.sampled_at)}`
            : '今日缺少零点时段基准'
            : `区间新增合计 · ${platform.toy_days ?? 0}/${data.dates.length} 天有新增游玩数据`}
        </p>}
        {counter && <p className="panel-note">
          {hours ? platform.counter?.sampled_at && `今日采样 ${hourLabel(platform.counter.sampled_at)} · `
            : `区间新增合计 · ${platform.counter?.measured_days ?? 0}/${data.dates.length} 天有数据 · `}
          {counterComparison?.previous.sampled_at
            ? `昨日同小时采样 ${hourLabel(counterComparison.previous.sampled_at)} · ` : ''}
          {'缺少有效基线或后续采样时留空'}
        </p>}
        {!counter && id !== 'taptap' && current?.sampled_at && baseline?.sampled_at && <p className="panel-note">
          同小时采样 · 今日 {hourLabel(current.sampled_at)} / 昨日 {hourLabel(baseline.sampled_at)}
        </p>}
        {hours && keys.every(key => platform.metrics[key] == null) && id === 'wechat' &&
          <p className="panel-note">微信已接入完整日报，当前没有可核验的今日实时数据。</p>}
        {hours && keys.every(key => platform.metrics[key] == null) && id === 'xiaohongshu' &&
          <p className="panel-note">小红书已核对发布状态，现有渠道未提供今日运营指标。</p>}
        <dl className="platform-metrics">
          {keys.map(key => {
            const value = platform.metrics[key] ?? null
            if (id === 'taptap' && key === 'active_exposure_rate') {
              const pair = hours && showYesterday ? platform.active_exposure?.comparison : undefined
              return <div key={key}><dt>活跃/曝光转化率</dt><dd>{formatMetric(key, value)}</dd>
                <ActiveExposureReadout value={platform.active_exposure} multiDay={data.dates.length > 1} noteOnly />
                {pair?.current.rate != null && pair.previous.rate != null && <div className="rank-yesterday">
                  {pair.current.rate !== value && <>可比今日 {positionCtr(pair.current.rate)}</>}
                  <ComparedMetric metric={key} current={pair.current.rate} previous={pair.previous.rate}
                    currency={platform.currency} label="昨同小时" />
                </div>}
              </div>
            }
            const account = id === 'taptap' && (key === 'dau' || key === 'estimated_dau')
            const positionKey = id === 'taptap' ? key === 'impressions' ? 'impressions' : key === 'click_rate' ? 'ctr'
              : key === 'position_clicks' ? 'clicks' : undefined : undefined
            const miniRate = id === 'taptap' && key === 'mini_app_start_rate'
            const sampled = miniRate ? undefined : positionKey ? positionCompare?.current[positionKey]
              : counter ? counterComparison?.current.metrics[key as CounterMetricKey] : account ? currentAccount?.[key] : current?.[key]
            const prior = miniRate ? undefined : positionKey ? positionCompare?.previous[positionKey]
              : counter ? counterComparison?.previous.metrics[key as CounterMetricKey] : account ? baselineAccount?.[key] : baseline?.[key]
            const change = sampled != null && prior != null ? dayChange(key, sampled, prior, platform.currency) : null
            return <div key={key}><dt>{id === '233' && key === 'revenue' ? '总收益' : id === 'taptap' && key === 'dau' ? '活跃账号'
              : id === 'taptap' && key === 'click_rate' ? '点击率' : miniRate ? '官方小游戏启动率' : rankLabels[key]}</dt>
              <dd>{formatMetric(key, value, platform.currency)}</dd>
              {change && <div className="rank-yesterday">
                <span>{sampled === value ? `${positionKey ? '昨同小时' : '昨日'} ${formatMetric(key, prior ?? null, platform.currency)}`
                  : `同小时 ${formatMetric(key, sampled ?? null, platform.currency)} / ${formatMetric(key, prior ?? null, platform.currency)}`}</span>
                <span className={'rank-change ' + change.tone}>{change.label}</span>
              </div>}
            </div>
          })}
        </dl>
        {id === 'taptap' && <PositionBreakdown value={platform.tap_position} compare={Boolean(hours && showYesterday)} inline />}
        {id === 'taptap' && <p className="panel-note tap-rate-note">点击率 = 总点击 ÷ 总曝光。{activeExposureDefinition}{conversionDefinition}
          {hours ? platform.mini_conversion?.rate != null ? ` 官方读数 · ${hourLabel(platform.mini_conversion.sampled_at)} 采样。`
            : ' 今日官方暂无可核实的启动率。' : ' 每日官方值见下方趋势，不对区间简单平均。'}
        </p>}
        <div className="platform-kpis"><h3>考核进度</h3><Rules rules={platform.rules} /></div>
      </Panel>})}
    </div> : <Panel><p className="empty">这款游戏暂无已上架的启用平台</p></Panel>}
    <TrendChart dates={hours ?? data.dates} series={data.trends} markers={data.release_markers} hourly={Boolean(hours)}
      compare={hours ? { enabled: showYesterday, onToggle: () => setShowYesterday(value => !value), yesterday,
        pairedToday: data.paired_today_hourly_trends } : undefined} />
  </>
}

export const gameLink = (gameId: string, data = true) => '#/games/' + encodeURIComponent(gameId) + (data ? '/metrics' : '')

function VideoTable({ rows: videos, names, compare, priorLabel }: {
  rows: VideoSample[]; names?: Map<string, string>; compare: boolean; priorLabel: string
}) {
  const [sort, setSort] = useState<TableSort>({ key: 'video_daily_views', direction: 'descending' })
  const rows = sortTableRows(videos, sort, (video, key) => {
    if (key === 'title') return video.title
    if (key === 'game') return names?.get(video.game_id)
    return video.metrics[key as VideoMetricKey]
  })
  const columns = [
    { label: '稿件', sortKey: 'title', firstDirection: 'ascending' as const },
    ...(names ? [{ label: '游戏', sortKey: 'game', firstDirection: 'ascending' as const }] : []),
    ...videoMetricKeys.map(key => ({ label: videoMetricLabels[key], sortKey: key })),
  ]
  return <Panel title={`视频明细（${rows.length} 条）`}>
    {rows.length > 0 && <p className="panel-note rank-summary-note">合计仅统计所选区间有有效采样的稿件{compare && '，不含对照值'}。</p>}
    <Table columns={columns} sort={{ current: sort, onChange: setSort }} empty={rows.length ? undefined : '所选区间暂无逐稿采样'} summary={
      <tr className="rank-summary"><th scope="row">稿件合计<small>{number.format(rows.length)} 条稿件</small></th>
        {names && <td>—</td>}
        {videoMetricKeys.map(key => <SummaryCell key={key} metric={key} rowCount={rows.length}
          stats={summarizeRankingMetric(videos, key, (video, field) => video.metrics[field as VideoMetricKey])} />)}
      </tr>}>
      {rows.map(video => <tr key={video.bvid}>
        <td><a className="row-title video-title" href={'https://www.bilibili.com/video/' + encodeURIComponent(video.bvid) + '/'} target="_blank" rel="noreferrer">{video.title}</a>
          {compare && video.sampled_at && <div className="rank-yesterday">
            {video.baseline_at && hourLabel(video.baseline_at) + ' → '}{hourLabel(video.sampled_at)}{!video.baseline_at && ' · 缺基线'}
          </div>}
        </td>
        {names && <td><a href={gameLink(video.game_id)}>{names.get(video.game_id)}</a></td>}
        {videoMetricKeys.map(key => <td key={key}>{formatMetric(key, video.metrics[key] ?? null)}
          {compare && <ComparedMetric metric={key} current={video.comparison?.current.metrics[key] ?? null}
            previous={video.comparison?.previous.metrics[key] ?? null} currency="CNY" label={priorLabel} />}
        </td>)}
      </tr>)}
    </Table>
  </Panel>
}

function PlatformView({ revision, range, setRange, selected, setSelected, ops }: {
  revision: number; range: AnalyticsRange; setRange: (range: AnalyticsRange) => void;
  selected: string; setSelected: (id: string) => void; ops: Operations
}) {
  const [showComparison, setShowComparison] = useState(true)
  const [sortByPlatform, setSortByPlatform] = useState<Partial<Record<string, TableSort>>>({})
  const comparisonRange = range === 'today' ? 'yesterday' : range === 'yesterday' ? 'day-before-yesterday' : ''
  const compare = Boolean(comparisonRange && showComparison)
  const platformResult = useData<Platform[]>('/platforms', revision)
  const choices = platformResult.data?.filter(platform => platform.enabled) ?? []
  const platform = choices.some(choice => choice.id === selected) ? selected : 'all'
  const result = useData<PlatformAnalytics>(platformResult.data ? '/analytics/by-platform' + query({ range, platform_id: platform }) : '', revision)
  const comparison = useData<PlatformAnalytics>(compare && platformResult.data && platform !== 'itch' && platform !== 'bilibili-video' &&
    (platform !== 'bilibili-toy' || range !== 'today')
    ? '/analytics/by-platform' + query({ range: comparisonRange, platform_id: platform }) : '', revision)
  function toggleCompare() {
    setShowComparison(!compare)
    if (!comparisonRange) setRange(platform === douyinCardPlatform ? 'yesterday' : 'today')
  }
  return <>
    <Result result={platformResult}>{() => <Panel>
      <div className="platform-tabs" role="group" aria-label="发行平台">
        {[{ id: 'all', name: '全部' }, ...choices].map(choice => <button type="button" key={choice.id}
          aria-pressed={platform === choice.id} onClick={() => setSelected(choice.id)}>{choice.name}</button>)}
        {platform !== 'all' && <button type="button" className="platform-sync-action" disabled={ops.busy}
          onClick={() => void ops.trigger({ platform })}>更新当前平台</button>}
      </div>
    </Panel>}</Result>
    <Result result={result}>{data => <>
      <PeriodLabel {...data} utc={platform === 'playgama-sandbox'} completeDays={platform === douyinCardPlatform} />
      <PlatformRank key={platform} data={data} platform={platform}
        comparison={comparison} compare={compare} toggleCompare={toggleCompare} selectedSort={sortByPlatform[platform]}
        onSort={sort => setSortByPlatform(current => ({ ...current, [platform]: sort }))} />
      <TrendChart key={platform} dates={data.dates} series={data.trends} platform={platform} />
      {platform === 'bilibili-video' && <VideoTable rows={data.videos ?? []} names={new Map(data.games.map(game => [game.game_id, game.game_name]))}
        compare={compare} priorLabel={data.range === 'yesterday' ? '前天同小时' : '昨同小时'} />}
    </>}</Result>
  </>
}

function GameView({ revision, id, range }: { revision: number; id: string; range: GameAnalyticsRange }) {
  const result = useData<GameAnalytics>(id ? '/analytics/by-game' + query({ game_id: id, range }) : '', revision)
  return id ? <Result result={result}>{data => <GamePlatforms data={data} />}</Result> : <p className="empty">暂无游戏可选择</p>
}

export function GameMetrics({ id, revision }: { id: string; revision: number }) {
  const [range, setRange] = useState<GameAnalyticsRange>('7d')
  return <div className="analytics-stack">
    <div className="analytics-controls"><RangePicker value={range} options={gameAnalyticsRanges} onChange={setRange} /></div>
    <GameView revision={revision} id={id} range={range} />
  </div>
}

export function AnalyticsPage({ revision, ops, hash, replaceHash }: {
  revision: number; ops: Operations; hash: string; replaceHash: (value: string) => void
}) {
  const params = new URLSearchParams(hash.split('?')[1])
  const view = params.get('view') === 'game' ? 'game' : 'platform'
  const platform = params.get('platform') ?? 'all'
  const dailyPlatform = (id: string) => id === 'bilibili-video' || id === 'itch'
  const ranges = platform === douyinCardPlatform ? allRanges.filter(value => value !== 'today') : allRanges
  const range = ranges.find(value => value === params.get('range')) ??
    (platform === '233' || platform === douyinCardPlatform ? 'yesterday' : dailyPlatform(platform) ? 'today' : '7d')
  const gameRange = gameAnalyticsRanges.find(value => value === params.get('gameRange')) ?? '7d'
  const selected = params.get('game') ?? ''
  function select(key: string, value: string) {
    params.set(key, value)
    if (key === 'platform' && dailyPlatform(value)) params.set('range', 'today')
    if (key === 'platform' && (value === '233' || value === douyinCardPlatform)) params.set('range', 'yesterday')
    replaceHash('#/analytics?' + params.toString())
  }
  const games = useData<Game[]>(view === 'game' ? '/games' : '', revision)
  const id = games.data?.find(game => game.id === selected)?.id ?? games.data?.[0]?.id ?? ''
  return <>
    <Header title="数据中心" actions={<OperationsActions ops={ops} scope={view === 'platform' ? { platform } : { game: id }} />} />
    <div className="analytics-stack">
      <OperationsStatus ops={ops} />
      <div className="panel analytics-controls">
        <div className="segmented" role="group" aria-label="数据视角">
          <button type="button" aria-pressed={view === 'platform'} onClick={() => select('view', 'platform')}>按平台看游戏</button>
          <button type="button" aria-pressed={view === 'game'} onClick={() => select('view', 'game')}>按游戏看平台</button>
        </div>
        {view === 'platform'
          ? <RangePicker value={range} options={ranges} onChange={value => select('range', value)} />
          : <div className="analytics-controls game-controls">
            {games.data && <label className="game-select">游戏 <Select value={id} options={games.data.map(game => ({ value: game.id, label: game.name }))}
              onChange={event => select('game', event.target.value)} /></label>}
            <RangePicker value={gameRange} options={gameAnalyticsRanges} onChange={value => select('gameRange', value)} />
          </div>}
      </div>
      {view === 'platform' ? <PlatformView revision={revision} range={range} setRange={value => select('range', value)} selected={platform} setSelected={value => select('platform', value)} ops={ops} />
        : <Result result={games}>{() => <GameView revision={revision} id={id} range={gameRange} />}</Result>}
    </div>
  </>
}

export const summaryMetric = (metrics: MetricSummary, key: MetricKey) =>
  formatMetric(key, key === 'revenue' ? metrics.revenue_cny : metrics[key])
