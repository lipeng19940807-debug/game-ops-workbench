export const douyinCardPlatform = 'douyin-interest-card'
export const douyinCardName = '抖音兴趣卡'
export const douyinCardDataNote = '来源为抖音创作者中心官方日报，按北京时间统计，通常次日更新。暂无读数显示为 —。区间只合计已有的次数，人数、比率和平均时长看单日。'

export const douyinCardFields = {
  show_cnt: ['曝光次数', 'count', true],
  show_user_cnt: ['曝光用户数', 'count'],
  interact_user_cnt: ['互动用户数', 'count'],
  interact_rate: ['用户互动率', 'ratio'],
  click_cnt: ['点击次数', 'count', true],
  click_rate: ['页面点击率', 'ratio'],
  dislike_user_cnt: ['不感兴趣用户数', 'count'],
  collect_user_cnt: ['收藏用户数', 'count'],
  share_cnt: ['分享次数', 'count', true],
  stay_duration_avg: ['人均停留时长', 'second'],
  skip_2s_rate: ['2 秒跳过率', 'ratio'],
  dislike_rate: ['不感兴趣率', 'ratio'],
  card_stay_duration_avg: ['卡面人均停留时长', 'second'],
  landing_user_cnt: ['落地页用户数', 'count'],
  landing_visit_cnt: ['落地页访问次数', 'count', true],
  landing_stay_duration_avg: ['落地页人均停留时长', 'second'],
} as const satisfies Record<string, readonly [string, 'count' | 'ratio' | 'second', true?]>

export type DouyinCardField = keyof typeof douyinCardFields
export type DouyinCardMetricKey = `douyin_${DouyinCardField}`

const definitions = Object.entries(douyinCardFields) as [DouyinCardField, readonly [string, 'count' | 'ratio' | 'second', true?]][]
export const douyinCardMetricKeys = definitions.map(([key]) => ('douyin_' + key) as DouyinCardMetricKey)
export const douyinCardLabels = Object.fromEntries(definitions.map(([key, [label]]) => ['douyin_' + key, label])) as Record<DouyinCardMetricKey, string>
export const douyinCardTotals = douyinCardMetricKeys.filter(key => douyinCardFields[key.slice(7) as DouyinCardField].length === 3)

export function douyinCardUnit(key: string) {
  if (!Object.hasOwn(douyinCardLabels, key)) return undefined
  return douyinCardFields[key.slice(7) as DouyinCardField][1]
}
