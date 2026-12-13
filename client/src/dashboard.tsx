import { useState } from 'react'
import { Activity, ClipboardList, Clock, Eye, Repeat2, Star, Wallet } from 'lucide-react'
import type { AnalyticsOverview, AnalyticsRange, Dashboard, MetricKey, Reminder } from '../../shared/model'
import { allRanges, gameLink, KpiBadge, kpiLabels, PeriodLabel, RangePicker, summaryMetric } from './analytics'
import { query, useData } from './api'
import type { PageProps } from './games'
import { TaskView } from './tasks'
import { positionCtr, positionIsPartial, positionNumber } from './tap-position'
import { OperationsActions, OperationsStatus, type Operations } from './operations'
import { decimal, Header, number, Panel, Result, Table } from './ui'
import { sortTableRows, type TableSort } from './table-sort'

const cards = [
  { title: '总曝光', key: 'impressions', icon: Eye, color: 'blue' },
  { title: '总日活', key: 'dau', icon: Activity, color: 'green' },
  { title: '总收益', key: 'revenue', icon: Wallet, color: 'amber' },
  { title: '平均次日留存', key: 'd1_retention', icon: Repeat2, color: 'blue' },
  { title: '平均评分', key: 'rating', icon: Star, color: 'amber' },
  { title: '平均游戏时长', key: 'avg_playtime_sec', icon: Clock, color: 'green' },
  { title: '未完成待办', key: 'tasks', icon: ClipboardList, color: 'violet' },
] as const satisfies Array<{ title: string; key: MetricKey | 'tasks'; icon: typeof Eye; color: string }>

function reminderInfo(reminder: Reminder) {
  if (reminder.type === 'version') return {
    label: '版本落后',
    tag: <span className="badge violet">版本落后</span>,
    text: `线上 ${reminder.live_version} · 主版本 ${reminder.current_version}`,
  }
  if (reminder.type === 'anomaly') {
    const change = reminder.change_percent
    const unit = reminder.metric === 'dau' ? '' : '¥'
    return {
      label: '数据异动',
      tag: <span className={'badge ' + (change > 0 ? 'blue' : 'red')}>数据异动</span>,
      text: `${reminder.metric === 'dau' ? '日活' : '收益'} ${change > 0 ? '+' : ''}${decimal.format(change)}% · ${reminder.date} ${unit}${decimal.format(reminder.current_value)} / 前 7 日均值 ${unit}${decimal.format(reminder.baseline)}`,
    }
  }
  const { rule } = reminder
  const suffix = rule.unit ?? ''
  return {
    label: kpiLabels[rule.status],
    tag: <KpiBadge status={rule.status} />,
    text: `${rule.metric_label} ${decimal.format(rule.current_value!)}${suffix} / ${rule.operator} ${decimal.format(rule.target_value)}${suffix}`,
  }
}

export function DashboardPage(props: PageProps & { ops: Operations }) {
  const [range, setRange] = useState<AnalyticsRange>('yesterday')
  const [sort, setSort] = useState<TableSort | null>(null)
  const result = useData<AnalyticsOverview>('/analytics/overview' + query({ range }), props.revision)
  const focus = useData<Dashboard>('/dashboard', props.revision)
  return <>
    <Header title="总览仪表盘" actions={<div className="analytics-controls dashboard-actions">
      <RangePicker value={range} options={allRanges} onChange={setRange} />
      <OperationsActions ops={props.ops} compact />
    </div>} />
    <div className="analytics-stack">
      <OperationsStatus ops={props.ops} />
      <Result result={result}>{data => <>
        <PeriodLabel {...data} />
        <div className="stats analytics-stats">{cards.map(({ title, key, icon: Icon, color }) => (
          <article className="panel stat" key={key}>
            <div className="stat-top"><h2>{title}</h2><span className={'stat-icon ' + color}><Icon size={18} /></span></div>
            <div className="stat-value">{key === 'tasks' ? number.format(data.open_task_count) : summaryMetric(data.metrics, key)}</div>
            {key === 'impressions' && data.tap_position_summary && <p>
              TapTap 已测 {positionNumber(data.tap_position_summary.impressions)} · 覆盖 {data.tap_position_summary.measured}/{data.tap_position_summary.expected}
              {positionIsPartial(data.tap_position_summary) && ' · 部分数据'}
              {' · 已测点击率 ' + positionCtr(data.tap_position_summary.ctr)}
            </p>}
            {key === 'dau' && range === 'today' && <p className="live-estimate">预计日活 <strong>{summaryMetric(data.metrics, 'estimated_dau')}</strong></p>}
          </article>
        ))}</div>
        <Panel title="智能提醒" action={<span className="badge slate">{data.reminders.length} 条</span>}>
          <div className="reminders-table"><Table columns={[
            { label: '类型', sortKey: 'label', firstDirection: 'ascending' },
            { label: '游戏 / 平台', sortKey: 'game', firstDirection: 'ascending' },
            { label: '提醒内容', sortKey: 'text', firstDirection: 'ascending' },
            '操作',
          ]} sort={{ current: sort, onChange: setSort }} empty={!data.reminders.length ? '当前暂无提醒' : undefined}>
            {sortTableRows(data.reminders.map(reminder => ({ reminder, ...reminderInfo(reminder) })), sort,
              (item, key) => key === 'game' ? `${item.reminder.game_name} ${item.reminder.platform_name}` : item[key as 'label' | 'text']).map(({ reminder, tag, text }) => {
              const subject = reminder.type === 'kpi' ? reminder.rule.id : reminder.type === 'anomaly' ? reminder.metric : ''
              return <tr key={JSON.stringify([reminder.type, reminder.game_id, reminder.platform_id, subject])}>
                <td>{tag}</td><td><strong>{reminder.game_name}</strong><small>{reminder.platform_name}</small></td>
                <td>{text}</td>
                <td><a className="text-link" href={gameLink(reminder.game_id, reminder.type !== 'version')}>查看详情</a></td>
              </tr>
            })}
          </Table></div>
        </Panel>
      </>}</Result>
      <Panel title="今日聚焦" action={<a className="text-link" href="#/tasks">查看待办中心</a>}>
        <div className="panel-note">今日到期、已逾期与高优先级事项</div>
        <Result result={focus}>{data => <TaskView tasks={data.focus_tasks} global {...props} />}</Result>
      </Panel>
    </div>
  </>
}
