import type { DouyinCardMetricKey } from './douyin-interest-card.js'

export const gameStates = { operating: '运营中', developing: '开发中', maintenance: '维护中', retired: '已下架' } as const
export const reviewStates = {
  live: '已上线', reviewing: '审核中', pending: '待提审', scheduled: '定时上线', rejected: '被拒', offline: '已下架',
} as const
export const versionStates = {
  planned: '规划中', developing: '开发中', draft: '资料草稿', reviewing: '审核中',
  scheduled: '定时上线', rejected: '未过审', released: '已上线', archived: '已下架', historical: '历史版本',
} as const
export const taskStates = { todo: '待办', doing: '进行中', done: '已完成' } as const
export const priorities = { high: '高', medium: '中', low: '低' } as const

export interface Rule {
  id: string
  metric_key: string
  metric_label: string
  unit: string | null
  operator: string
  target_value: number
  warning_value: number | null
  description: string | null
}

export interface Platform {
  id: string
  name: string
  region: string
  currency: string
  enabled: number
  kpi_rules: Rule[]
}

export interface Binding {
  platform_id: string
  platform_name: string
  platform_app_id: string | null
  live_version: string | null
  review_status: keyof typeof reviewStates
  store_url: string | null
}

export interface Game {
  id: string
  name: string
  slug: string
  status: keyof typeof gameStates
  current_version: string | null
  latest_version: string | null
  description: string | null
  open_task_count: number
  platforms: Binding[]
}

export interface Version {
  id: string
  game_id: string
  version_code: string
  title: string | null
  status: keyof typeof versionStates
  changelog: string | null
  planned_date: string | null
  released_date: string | null
}

export interface Task {
  id: string
  game_id: string | null
  version_id: string | null
  platform_id: string | null
  title: string
  notes: string | null
  priority: keyof typeof priorities
  status: keyof typeof taskStates
  due_date: string | null
  completed_at: string | null
  game_name: string | null
  platform_name: string | null
  version_code: string | null
}

export interface Goal {
  id: string
  title: string
  platform: string
  week_start: string
  target_count: number
  current_count: number | null
  updated_at: string
}

export interface Metric {
  id: number
  platform_name: string
  stat_date: string
  is_final: number
  impressions: number | null
  dau: number | null
  estimated_dau: number | null
  d1_retention: number | null
  revenue: number | null
  revenue_cny?: number | null
  currency: string
  rating: number | null
  avg_playtime_sec: number | null
  extra_metrics?: Record<string, unknown> | null
  tap_position?: TapPositionView
  mini_conversion?: TapMiniConversionSample
}

export interface Dashboard {
  today: string
  game_count: number
  operating_count: number
  doing_count: number
  impressions: number | null
  dau: number
  estimated_dau: number
  revenue_cny: number
  d1_retention: number | null
  has_metrics: boolean
  focus_tasks: Task[]
  tap_position_summary?: TapPositionView
}

export const analyticsRanges = ['today', 'yesterday', '7d', '30d'] as const
export type AnalyticsRange = typeof analyticsRanges[number]
export const platformAnalyticsRanges = [...analyticsRanges, 'day-before-yesterday'] as const
export type PlatformAnalyticsRange = typeof platformAnalyticsRanges[number]
export const gameAnalyticsRanges = ['today', '7d', '30d'] as const
export type GameAnalyticsRange = typeof gameAnalyticsRanges[number]
export const metricKeys = ['impressions', 'dau', 'estimated_dau', 'd1_retention', 'revenue', 'rating', 'avg_playtime_sec'] as const
export type MetricKey = typeof metricKeys[number]
export const metricLabels: Record<MetricKey, string> = {
  impressions: '曝光', dau: '日活跃', estimated_dau: '预计日活', d1_retention: '次日留存',
  revenue: '收益', rating: '评分', avg_playtime_sec: '平均时长',
}
export const tapTapMetricKeys = ['store_pv', 'mini_new_devices', 'click_rate', 'position_clicks', 'mini_app_start_rate', 'active_exposure_rate'] as const
export type TapTapMetricKey = typeof tapTapMetricKeys[number]
export const tapTapMetricLabels: Record<TapTapMetricKey, string> = {
  store_pv: '商店浏览', mini_new_devices: '新增设备', click_rate: '展示位点击率', position_clicks: '展示位点击',
  mini_app_start_rate: '进入游戏转化率', active_exposure_rate: '活跃/曝光转化率',
}
export type TapTapMetrics = Record<TapTapMetricKey, number | null>
export interface TapMiniConversionSample {
  game_id: string
  app_id: string
  stat_date: string
  sampled_at: string
  hour_start: string | null
  is_final: boolean
  rate: number | null
  state: 'reported' | 'unverified_zero'
}
/** Workbench ratio; separate from TapTap's official mini-game funnel. Counts use only the paired sample. */
export interface TapActiveExposurePair {
  active: number | null
  impressions: number | null
  rate: number | null
  matched: number
  expected: number
  sampled_at: string | null
}
export interface TapActiveExposureView extends TapActiveExposurePair {
  comparison?: {
    basis: 'same-hour' | 'complete-days'
    current: TapActiveExposurePair
    previous: TapActiveExposurePair
  }
}
export type TapPositionCoverage = 'android+ios' | 'android' | 'ios' | 'none'
export type TapPositionSideStatus = 'available' | 'missing' | 'not_applicable'
export interface TapPositionCounts {
  impressions: number | null
  clicks: number | null
  ctr: number | null
}
export interface TapPositionSide {
  status: TapPositionSideStatus
  impressions: number | null
  clicks: number | null
  sampled_at?: string
  evidence?: string
}
export interface TapPositionReading extends TapPositionCounts {
  game_id: string
  app_id: string
  stat_date: string
  sampled_at: string
  hour_start: string | null
  is_final: boolean
  coverage: TapPositionCoverage
  android: TapPositionSide
  ios: TapPositionSide
}
export interface TapPositionComparison {
  basis: 'same-hour' | 'complete-days'
  hour_start: string | null
  current: TapPositionCounts & { sampled_at: string }
  previous: TapPositionCounts & { sampled_at: string }
  comparable_games: number
  coverage_complete: boolean
}
export interface TapPositionView extends TapPositionCounts {
  android: TapPositionCounts & { available: number; missing: number; not_applicable: number }
  ios: TapPositionCounts & { available: number; missing: number; not_applicable: number }
  expected: number
  measured: number
  complete: number
  dual: number
  android_only: number
  ios_only: number
  sampled_at: string | null
  reading?: TapPositionReading
  legacy?: { days: number; impressions: number | null; click_rate: number | null }
  comparison?: TapPositionComparison
}
export const itchMetricKeys = ['itch_daily_views', 'itch_daily_downloads', 'itch_daily_purchases'] as const
export type ItchMetricKey = typeof itchMetricKeys[number]
export const itchMetricLabels: Record<ItchMetricKey, string> = {
  itch_daily_views: '新增浏览', itch_daily_downloads: '新增下载', itch_daily_purchases: '新增购买',
}
export type ItchMetrics = Record<ItchMetricKey, number | null>
export const toyMetricKeys = ['toy_daily_plays', 'toy_daily_likes', 'toy_daily_favorites', 'toy_daily_comments', 'toy_daily_shares'] as const
export type ToyMetricKey = typeof toyMetricKeys[number]
export const toyMetricLabels: Record<ToyMetricKey, string> = {
  toy_daily_plays: '新增游玩', toy_daily_likes: '净增点赞', toy_daily_favorites: '净增收藏',
  toy_daily_comments: '净增评论', toy_daily_shares: '新增分享',
}
export type ToyMetrics = Record<ToyMetricKey, number | null>
export interface ToyDay {
  metrics: ToyMetrics
  baseline_at: string | null
  sampled_at: string | null
}
export const videoMetricKeys = ['video_daily_views', 'video_daily_likes', 'video_daily_coins', 'video_daily_favorites', 'video_daily_comments', 'video_daily_danmaku', 'video_daily_shares'] as const
export type VideoMetricKey = typeof videoMetricKeys[number]
export const videoMetricLabels: Record<VideoMetricKey, string> = {
  video_daily_views: '新增播放', video_daily_likes: '净增点赞', video_daily_coins: '新增投币',
  video_daily_favorites: '净增收藏', video_daily_comments: '净增评论', video_daily_danmaku: '净增弹幕', video_daily_shares: '新增分享',
}
export type CounterMetricKey = VideoMetricKey | ItchMetricKey
export type CounterMetrics = Partial<Record<CounterMetricKey, number | null>>
export interface CounterPoint {
  metrics: CounterMetrics
  baseline_at: string | null
  sampled_at: string | null
}
export interface CounterComparison {
  current: CounterPoint
  previous: CounterPoint
  counts: CounterMetrics
}
export interface CounterSummary {
  sampled_at: string | null
  measured_days: number
  measured_units: number
  total_units: number
  comparison?: CounterComparison
}
export interface VideoSample {
  bvid: string
  game_id: string
  title: string
  sampled_at: string | null
  baseline_at: string | null
  metrics: CounterMetrics
  comparison?: CounterComparison
}
export const playgamaMetricKeys = ['sandbox_30s_sessions_utc', 'sandbox_30s_users_utc'] as const
export type PlaygamaMetricKey = typeof playgamaMetricKeys[number]
export const playgamaMetricLabels: Record<PlaygamaMetricKey, string> = {
  sandbox_30s_sessions_utc: '30 秒会话', sandbox_30s_users_utc: '每日去重玩家',
}
export type PlaygamaMetrics = Record<PlaygamaMetricKey, number | null>
export const arkMoneyKeys = ['ark_ad_revenue', 'ark_iap_revenue', 'ark_bonus', 'ark_refund'] as const
export const arkDailyKeys = ['ark_ecpm', 'ark_avg_duration_raw', 'ark_ad_arpu', 'ark_iap_arpu'] as const
export type ArkMetricKey = typeof arkMoneyKeys[number] | typeof arkDailyKeys[number]
export const arkMetricLabels: Record<ArkMetricKey, string> = {
  ark_ad_revenue: '广告预估收益', ark_iap_revenue: '充值预估收益', ark_bonus: '激励奖金', ark_refund: '退款预估承担金额',
  ark_ecpm: 'eCPM', ark_avg_duration_raw: '平均时长（平台原值）', ark_ad_arpu: '广告 ARPU', ark_iap_arpu: '充值 ARPU',
}
export const ruleOperators = ['>=', '<=', '>', '<'] as const
export type KpiStatus = 'pass' | 'warning' | 'fail'
export type MetricSummary = Record<MetricKey, number | null> & { revenue_cny: number | null }
export type PlatformMetrics = MetricSummary & Partial<TapTapMetrics & PlaygamaMetrics & ToyMetrics & Record<ArkMetricKey, number | null>> & CounterMetrics & Partial<Record<DouyinCardMetricKey, number | null>>

export interface KpiEvaluation extends Rule {
  status: KpiStatus | null
  current_value: number | null
  progress_percent: number | null
  stat_date: string | null
}

export interface PlatformAssessment {
  platform_id: string
  platform_name: string
  currency: string
  rules: KpiEvaluation[]
  kpi_summary: Record<KpiStatus | 'unavailable', number>
}

export interface AnalyticsPeriod<Range extends PlatformAnalyticsRange = AnalyticsRange> {
  range: Range
  start_date: string
  end_date: string
  dates: string[]
}

export interface TrendSeries {
  id: string
  name: string
  points: Array<PlatformMetrics & { date: string; is_partial: boolean; sampled_at?: string; dau_sampled_at?: string; stat_date?: string;
    tap_position_coverage?: TapPositionCoverage; tap_position_complete?: boolean; position_sampled_at?: string; mini_conversion_sampled_at?: string;
    active_exposure?: TapActiveExposureView }>
}

export interface ReleaseMarker {
  version_code: string
  title: string | null
  released_date: string
}

export interface PlatformAnalytics extends AnalyticsPeriod<PlatformAnalyticsRange> {
  games: Array<{
    game_id: string
    game_name: string
    metrics: PlatformMetrics
    assessments: PlatformAssessment[]
    toy_days?: number
    toy_today?: ToyDay
    toy_yesterday_same_hour?: ToyDay
    counter?: CounterSummary
    tap_position?: TapPositionView
    mini_conversion?: TapMiniConversionSample
    active_exposure?: TapActiveExposureView
  }>
  trends: TrendSeries[]
  videos?: VideoSample[]
  tap_position_summary?: TapPositionView
  tap_active_exposure_summary?: TapActiveExposureView
}

export interface GameAnalytics extends AnalyticsPeriod<GameAnalyticsRange> {
  platforms: Array<PlatformAssessment & {
    metrics: PlatformMetrics; live_version: string | null; stat_date?: string; toy_days?: number; toy_today?: ToyDay; counter?: CounterSummary;
    tap_position?: TapPositionView
    mini_conversion?: TapMiniConversionSample
    active_exposure?: TapActiveExposureView
  }>
  trends: TrendSeries[]
  release_markers: ReleaseMarker[]
  trend_hours?: string[]
  yesterday_hourly_trends?: TrendSeries[]
  paired_today_hourly_trends?: TrendSeries[]
}

type ReminderContext = { game_id: string; game_name: string; platform_id: string; platform_name: string }
export type Reminder = ReminderContext & (
  | { type: 'kpi'; rule: KpiEvaluation & { status: 'warning' | 'fail' } }
  | { type: 'anomaly'; metric: 'dau' | 'revenue_cny'; date: string; current_value: number; baseline: number; change_percent: number }
  | { type: 'version'; live_version: string; current_version: string }
)

export interface AnalyticsOverview extends AnalyticsPeriod {
  metrics: MetricSummary
  open_task_count: number
  reminders: Reminder[]
  last_sync: { status: string; started_at: string; finished_at: string | null } | null
  tap_position_summary?: TapPositionView
  tap_active_exposure_summary?: TapActiveExposureView
}

export interface MetricWriteError {
  index: number
  row?: number
  platform_id?: string
  message: string
}

export interface MetricWriteResult {
  ingested: number
  skipped: number
  errors: MetricWriteError[]
}

export interface CsvPreview extends MetricWriteResult {
  valid: number
  records: Array<{
    row: number; game_id: string; platform_id: string; stat_date: string; currency: string
    metrics: Record<MetricKey, number | null>
  }>
}

export type SyncStatus = 'running' | 'success' | 'partial_failed' | 'failed'

export interface SyncPlatformResult {
  note?: string
  platform_id: string
  platform_name: string
  status: 'pending' | 'running' | 'success' | 'failed'
  ingested: number
  skipped: number
  errors: string[]
}

export interface SyncJob {
  id: string
  trigger_type: string
  platform_id: string | null
  game_id: string | null
  mode: 'reference' | 'command' | null
  status: SyncStatus
  message: string | null
  started_at: string
  finished_at: string | null
  progress: { completed: number; total: number }
  platforms: SyncPlatformResult[]
}
