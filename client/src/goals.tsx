import { useState } from 'react'
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react'
import { beijingWeekStart, shiftDay } from '../../shared/goal-week'
import type { Goal } from '../../shared/model'
import { api, useData } from './api'
import { Field, Header, Result, RowActions, number, removeEditor } from './ui'
import type { OpenEditor } from './ui'

const weekDate = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', timeZone: 'UTC' })
const shortDate = (date: string) => weekDate.format(new Date(date + 'T00:00:00Z'))
const goalPath = (id: string) => '/goals/' + encodeURIComponent(id)
const reached = (goal: Goal) => goal.current_count !== null && goal.current_count >= goal.target_count

function editGoal(open: OpenEditor, week: string, goal?: Goal) {
  open({
    title: goal ? '编辑目标' : '新建目标',
    fields: <>
      <p className="muted wide">{week} 至 {shiftDay(week, 6)} · 北京时间</p>
      <Field label="平台"><input name="platform" required maxLength={40} defaultValue={goal?.platform} placeholder="例如 B站" /></Field>
      <Field label="目标名称"><input name="title" required maxLength={120} defaultValue={goal?.title} placeholder="例如 粉丝突破 100" /></Field>
      <Field label="达成所需粉丝数"><input name="target_count" type="number" min={1} step={1} required defaultValue={goal?.target_count} placeholder="突破 100 填 101" /></Field>
      <Field label="当前粉丝数（可留空）"><input name="current_count" type="number" min={0} step={1} defaultValue={goal?.current_count ?? ''} placeholder="未核实可留空" /></Field>
    </>,
    save: form => {
      const current = String(form.get('current_count') ?? '').trim()
      return api(goal ? goalPath(goal.id) : '/goals', goal ? 'PUT' : 'POST', {
        platform: String(form.get('platform') ?? '').trim(), title: String(form.get('title') ?? '').trim(), week_start: week,
        target_count: Number(form.get('target_count')), current_count: current ? Number(current) : null,
      })
    },
  })
}

function GoalCard({ goal, currentWeek, open, readOnly }: { goal: Goal; currentWeek: boolean; open: OpenEditor; readOnly: boolean }) {
  const current = goal.current_count
  const done = reached(goal)
  const status = current === null ? '待录入' : done ? '已达成' : '进行中'
  const progress = current === null ? null : Math.min(100, Math.floor(current / goal.target_count * 100))
  const platformTone = goal.platform === 'B站' ? 'blue' : goal.platform === '小红书' ? 'red' : 'slate'
  return <article className="panel goal-card" aria-labelledby={'goal-' + goal.id}>
    <div className="goal-card-line"><span className={'badge ' + platformTone}>{goal.platform}</span>
      <span className={'badge ' + (current === null ? 'slate' : done ? 'green' : 'blue')}>{status}</span></div>
    <h2 id={'goal-' + goal.id}>{goal.title}</h2>
    <dl className="goal-values">
      <div><dt>{currentWeek ? '当前粉丝' : '记录粉丝数'}</dt><dd>{current === null ? '—' : number.format(current)}</dd></div>
      <div><dt>达成所需</dt><dd>{number.format(goal.target_count)}</dd></div>
    </dl>
    <div className="goal-bar" role={progress === null ? undefined : 'progressbar'} aria-hidden={progress === null || undefined}
      aria-label={progress === null ? undefined : '达成进度'} aria-valuenow={progress ?? undefined}>
      <span style={{ width: (progress ?? 0) + '%' }} className={done ? 'achieved' : undefined} />
    </div>
    <div className="goal-card-line goal-footer">
      <span className="muted">{current === null ? '待录入粉丝数' : done ? '达到本周目标' : `还差 ${number.format(goal.target_count - current)} 位粉丝`}</span>
      {!readOnly && <RowActions name={goal.platform + goal.title} edit={() => editGoal(open, goal.week_start, goal)}
        remove={() => open(removeEditor('删除目标', `确定删除「${goal.platform} · ${goal.title}」？`, () => api(goalPath(goal.id), 'DELETE')))} />}
    </div>
  </article>
}

export function GoalsPage({ revision, open }: { revision: number; open: OpenEditor }) {
  const [offset, setOffset] = useState(0)
  const week = shiftDay(beijingWeekStart(), offset * 7)
  const end = shiftDay(week, 6)
  const readOnly = location.hostname.endsWith('.chatgpt.site')
  const result = useData<Goal[]>('/goals', revision)
  return <>
    <Header title="目标管理" subtitle="按周记录粉丝目标与达成进度。" actions={!readOnly &&
      <button type="button" className="button primary" onClick={() => editGoal(open, week)}><Plus />新建目标</button>} />
    <Result result={result}>{data => {
      const goals = data.filter(goal => goal.week_start === week)
      const done = goals.filter(reached).length
      const pending = goals.filter(goal => goal.current_count === null).length
      return <>
        <section className="panel goal-week" aria-label="目标统计周">
          <div className="goal-week-controls">
            <button type="button" className="button secondary" aria-label="上一周" onClick={() => setOffset(n => n - 1)}><ChevronLeft /></button>
            <strong aria-live="polite">{offset === 0 && '本周 · '}{shortDate(week)}–{shortDate(end)}</strong>
            <button type="button" className="button secondary" aria-label="下一周" onClick={() => setOffset(n => n + 1)}><ChevronRight /></button>
          </div>
          {offset !== 0 && <button type="button" className="text-link" onClick={() => setOffset(0)}>回到本周</button>}
        </section>
        <section className="panel goal-summary" aria-labelledby="goal-summary-title">
          <h2 id="goal-summary-title">{offset === 0 ? '本周目标汇总' : '所选周目标汇总'}</h2>
          <dl aria-live="polite">
            <div><dt>目标</dt><dd>{number.format(goals.length)}</dd></div>
            <div><dt>已达成</dt><dd>{number.format(done)}</dd></div>
            <div><dt>进行中</dt><dd>{number.format(goals.length - done - pending)}</dd></div>
            <div><dt>待录入</dt><dd>{number.format(pending)}</dd></div>
          </dl>
        </section>
        {goals.length ? <div className="goal-grid">{goals.map(goal => <GoalCard key={goal.id} goal={goal} currentWeek={offset === 0} open={open} readOnly={readOnly} />)}</div>
          : <div className="panel empty" role="status">这一周还没有目标。{!readOnly && <> <button type="button" className="text-link" onClick={() => editGoal(open, week)}>新建目标</button></>}</div>}
        <p className="goal-note">北京时间，周一至周日。粉丝数以手动录入为准。{readOnly && ' 此处为私有只读快照，可在本机工作台录入。'}</p>
      </>
    }}</Result>
  </>
}
