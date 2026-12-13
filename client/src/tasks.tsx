import { useState } from 'react'
import { Columns3, List, Plus } from 'lucide-react'
import { priorities, taskStates } from '../../shared/model'
import type { Game, Platform, Task, Version } from '../../shared/model'
import { api, closedGamesPath, isHostedSite, query, useData } from './api'
import type { PageProps } from './games'
import { sortTableRows, type TableSort } from './table-sort'
import { badge, Field, fields, Header, Panel, removeEditor, Result, RowActions, Select, Table } from './ui'
import type { Editor, OpenEditor } from './ui'
import { TaskGameFilter, taskGameOptions } from './task-game-filter'

type TaskGame = Pick<Game, 'id' | 'name'>
type TaskDefaults = Partial<Pick<Task, 'status' | 'priority'>>
type BoardGrouping = { by: 'status' } | { by: 'game'; selectedGame?: TaskGame; defaults: TaskDefaults }

const groupingOptions = { status: '按状态', game: '按游戏' } as const

function TaskFields({ task, game, defaults, revision }: {
  task?: Task; game?: TaskGame; defaults: TaskDefaults; revision: number
}) {
  const games = useData<Game[]>('/games', revision)
  const closed = useData<string[]>(isHostedSite() ? closedGamesPath : '', revision)
  const platforms = useData<Platform[]>('/platforms', revision)
  const [gameId, setGameId] = useState(game?.id ?? task?.game_id ?? '')
  const [versionId, setVersionId] = useState(task?.version_id ?? '')
  const versions = useData<Version[]>(gameId ? '/games/' + gameId + '/versions' : '', revision)
  const editableGames = (games.data ?? []).filter(g => !closed.data?.includes(g.id) || g.id === gameId)
  const nameCounts = new Map<string, number>()
  for (const item of editableGames) nameCounts.set(item.name, (nameCounts.get(item.name) ?? 0) + 1)
  const gameOptions = [{ value: '', label: '全局待办' }, ...editableGames.map(g => ({
    value: g.id, label: nameCounts.get(g.name) === 1 ? g.name : g.name + '（' + g.slug + '）',
  }))]
  if (gameId && !gameOptions.some(g => g.value === gameId)) gameOptions.push({ value: gameId, label: task?.game_name ?? gameId })
  const versionOptions = [{ value: '', label: '不关联版本' }, ...(gameId ? versions.data ?? [] : []).map(v => ({ value: v.id, label: v.version_code }))]
  if (versionId && !versionOptions.some(v => v.value === versionId)) versionOptions.push({ value: versionId, label: task?.version_code ?? versionId })
  const platformOptions = [{ value: '', label: '不关联平台' }, ...(platforms.data ?? []).map(p => ({ value: p.id, label: p.name }))]
  if (task?.platform_id && !platformOptions.some(p => p.value === task.platform_id)) {
    platformOptions.push({ value: task.platform_id, label: task.platform_name ?? task.platform_id })
  }
  return <>
    <Field label="待办标题" wide><input required maxLength={120} name="title" defaultValue={task?.title} /></Field>
    {game ? <><input type="hidden" name="game_id" value={game.id} /><Field label="游戏"><input readOnly value={game.name} /></Field></>
      : <Field label="关联游戏"><Select name="game_id" value={gameId} options={gameOptions}
        onChange={event => { setGameId(event.target.value); setVersionId('') }} /></Field>}
    <Field label="关联版本"><Select name={gameId ? 'version_id' : undefined} value={versionId} options={versionOptions}
      disabled={!gameId} onChange={event => setVersionId(event.target.value)} /></Field>
    {!gameId && <input type="hidden" name="version_id" value="" />}
    <Field label="关联平台"><Select key={task?.id ?? 'new'} name="platform_id" options={platformOptions} defaultValue={task?.platform_id ?? ''} /></Field>
    <Field label="截止日期"><input type="date" name="due_date" defaultValue={task?.due_date ?? ''} /></Field>
    <Field label="优先级"><Select name="priority" options={priorities} defaultValue={task?.priority ?? defaults.priority ?? 'medium'} /></Field>
    <Field label="状态"><Select name="status" options={taskStates} defaultValue={task?.status ?? defaults.status ?? 'todo'} /></Field>
    <Field label="备注" wide><textarea name="notes" rows={3} maxLength={12000} defaultValue={task?.notes ?? ''} /></Field>
    {(games.error || platforms.error || (gameId && versions.error)) && <p className="error-message wide" role="alert">关联选项加载失败</p>}
  </>
}

function taskEditor(revision: number, game?: TaskGame, task?: Task, defaults: TaskDefaults = {}): Editor {
  return {
    title: task ? '编辑待办' : '新建待办',
    fields: <TaskFields task={task} game={game} defaults={defaults} revision={revision} />,
    save: data => api(task ? '/tasks/' + task.id : '/tasks', task ? 'PATCH' : 'POST', fields(data)),
  }
}

interface TaskViewProps {
  tasks: Task[]
  global?: boolean
  open: OpenEditor
  revision: number
  refresh: () => void
  game?: Game
}

const priorityOrder = { high: 3, medium: 2, low: 1 }
const statusOrder = { todo: 1, doing: 2, done: 3 }

function taskSortValue(task: Task, key: string) {
  switch (key) {
    case 'completed': return Number(task.status === 'done')
    case 'title': return task.title
    case 'game_name': return task.game_name
    case 'priority': return priorityOrder[task.priority]
    case 'status': return statusOrder[task.status]
    case 'due_date': return task.due_date
  }
}

function groupTasksByGame(tasks: Task[], selectedGame?: TaskGame) {
  const groups = new Map<string | null, { game: TaskGame | null; tasks: Task[] }>()
  if (selectedGame) groups.set(selectedGame.id, { game: selectedGame, tasks: [] })
  for (const task of tasks) {
    const existing = groups.get(task.game_id)
    if (existing) {
      existing.tasks.push(task)
    } else {
      const game = task.game_id === null ? null : { id: task.game_id, name: task.game_name ?? task.game_id }
      groups.set(task.game_id, { game, tasks: [task] })
    }
  }
  return Array.from(groups.values()).sort((a, b) => {
    if (a.game === null || b.game === null) return Number(a.game === null) - Number(b.game === null)
    return a.game.name.localeCompare(b.game.name, 'zh-CN')
  })
}

export function TaskView({ tasks, global, open, revision, refresh, game, board }: TaskViewProps & { board?: BoardGrouping }) {
  const [busy, setBusy] = useState<string[]>([])
  const [error, setError] = useState('')
  const [sort, setSort] = useState<TableSort | null>(null)
  async function changeStatus(task: Task, status: Task['status']) {
    setBusy(value => [...value, task.id])
    setError('')
    try {
      await api('/tasks/' + task.id, 'PATCH', { status })
      refresh()
    } catch (failure) { setError((failure as Error).message) }
    finally { setBusy(value => value.filter(id => id !== task.id)) }
  }
  const check = (task: Task) => <input type="checkbox" className="check" checked={task.status === 'done'} disabled={busy.includes(task.id)}
    aria-label={(task.status === 'done' ? '重新打开' : '完成') + task.title}
    onChange={event => void changeStatus(task, event.target.checked ? 'done' : 'todo')} />
  const edit = (task: Task) => open(taskEditor(revision, game, task))
  const actions = (task: Task) => <RowActions name={task.title} edit={() => edit(task)}
    remove={() => open(removeEditor('删除待办', `确定删除「${task.title}」？`, () => api('/tasks/' + task.id, 'DELETE')))} />
  const gameLink = (task: Task) => task.game_id
    ? <a className="text-link" href={'#/games/' + task.game_id + '/tasks'}>{task.game_name}</a>
    : <span className="muted">全局待办</span>
  const columns = board?.by === 'game' ? groupTasksByGame(tasks, board.selectedGame).map(group => ({
    key: group.game?.id ?? '',
    name: group.game?.name ?? '全局待办',
    heading: group.game ? <a className="badge blue board-game-name" href={'#/games/' + group.game.id + '/tasks'}>
      {group.game.name}</a> : <span className="badge slate">全局待办</span>,
    tasks: group.tasks,
    createLabel: group.game ? '为' + group.game.name + '新建待办' : '新建全局待办',
    create: () => open(taskEditor(revision, group.game ?? undefined, undefined, board.defaults)),
  })) : board ? (Object.entries(taskStates) as Array<[Task['status'], string]>).map(([status, label]) => ({
    key: status,
    name: label,
    heading: badge(status, taskStates),
    tasks: tasks.filter(task => task.status === status),
    createLabel: '新建' + label + '任务',
    create: () => open(taskEditor(revision, game, undefined, { status })),
  })) : []
  return <>
    {error && <div role="alert" className="error-message">{error}</div>}
    {board ? <div className="board">{columns.map(column => <section className="board-column" key={column.key} aria-label={column.name}>
        <div className="board-heading"><h2>{column.heading} <span>{column.tasks.length}</span></h2>
          <button type="button" className="icon-button" aria-label={column.createLabel} title={column.createLabel}
            onClick={column.create}><Plus /></button></div>
        {column.tasks.map(task => <article className="task-card" key={task.id}>
          <div className="task-card-title">{check(task)}<button className="row-title" onClick={() => edit(task)}>{task.title}</button></div>
          <div className="task-card-meta">{board.by === 'game' ? badge(task.status, taskStates) : gameLink(task)}{badge(task.priority, priorities)}</div>
          <div className="task-card-meta"><small>{task.due_date || '无截止日期'}</small>{actions(task)}</div>
        </article>)}
        {!column.tasks.length && <p className="empty">暂无任务</p>}
      </section>)}
      {!columns.length && <p className="empty board-empty" role="status">没有符合条件的待办</p>}
    </div> : <Table columns={[
      { label: '完成', sortKey: 'completed' },
      { label: '待办事项', sortKey: 'title', firstDirection: 'ascending' },
      ...(global ? [{ label: '游戏', sortKey: 'game_name', firstDirection: 'ascending' as const }] : []),
      { label: '优先级', sortKey: 'priority' },
      { label: '状态', sortKey: 'status', firstDirection: 'ascending' },
      { label: '截止日期', sortKey: 'due_date', firstDirection: 'ascending' },
      '操作',
    ]} sort={{ current: sort, onChange: setSort }} empty={!tasks.length ? '没有符合条件的待办' : undefined}>
      {sortTableRows(tasks, sort, taskSortValue).map(task => <tr key={task.id}>
        <td>{check(task)}</td><td><button className="row-title" onClick={() => edit(task)}>{task.title}</button>
          {(task.version_code || task.platform_name) && <small>{[task.version_code, task.platform_name].filter(Boolean).join(' · ')}</small>}</td>
        {global && <td>{gameLink(task)}</td>}<td>{badge(task.priority, priorities)}</td><td>{badge(task.status, taskStates)}</td>
        <td>{task.due_date || '—'}</td><td>{actions(task)}</td>
      </tr>)}
    </Table>}
  </>
}

export function TaskSection({ game, revision, open, refresh }: PageProps & { game?: Game }) {
  const [gameKey, setGameKey] = useState('')
  const [priority, setPriority] = useState<Task['priority'] | ''>('')
  const [status, setStatus] = useState<Task['status'] | ''>('')
  const [showBoard, setShowBoard] = useState(false)
  const [groupBy, setGroupBy] = useState<keyof typeof groupingOptions>('status')
  const games = useData<Game[]>(game ? '' : '/games', revision)
  const hosted = !game && isHostedSite()
  const closed = useData<string[]>(hosted ? closedGamesPath : '', revision)
  const hidden = new Set(closed.data ?? [])
  const options = taskGameOptions((games.data ?? []).filter(item => !hidden.has(item.id)))
  const selectedIds = options.find(option => option.key === gameKey)?.ids ?? []
  const selected = new Set(selectedIds)
  const effectiveGameId = game?.id ?? (selectedIds.length === 1 ? selectedIds[0] : '')
  const tasks = useData<Task[]>('/tasks' + query({ game_id: effectiveGameId, priority, status }), revision)
  const board: BoardGrouping | undefined = showBoard && !game
    ? groupBy === 'game' ? {
      by: 'game',
      selectedGame: effectiveGameId ? games.data?.find(item => item.id === effectiveGameId) : undefined,
      defaults: { status: status || undefined, priority: priority || undefined },
    } : { by: 'status' }
    : undefined
  return <>
    {!game && <Header title="待办中心" subtitle="查看各游戏的研发与发行事项，按优先级安排工作。" />}
    <Panel><div className="filters">
      {!game && <TaskGameFilter options={options} value={gameKey} onChange={setGameKey} />}
      <label>优先级<Select options={{ '': '全部优先级', ...priorities }} value={priority} onChange={e => setPriority(e.target.value as Task['priority'] | '')} /></label>
      <label>状态<Select options={{ '': '全部状态', ...taskStates }} value={status} onChange={e => setStatus(e.target.value as Task['status'] | '')} /></label>
      <div className="grow" />
      {!game && <>
        {showBoard && <label>分组<Select options={groupingOptions} value={groupBy}
          onChange={event => setGroupBy(event.target.value as keyof typeof groupingOptions)} /></label>}
        <div className="segmented" role="group" aria-label="待办视图">
          <button type="button" aria-pressed={!showBoard} onClick={() => setShowBoard(false)}><List />列表</button>
          <button type="button" aria-pressed={showBoard} onClick={() => setShowBoard(true)}><Columns3 />看板</button>
        </div>
      </>}
      <button className="button primary" onClick={() => open(taskEditor(revision, game))}><Plus />新建待办</button>
    </div></Panel>
    {games.error && <p className="error-message" role="alert">{games.error}</p>}
    {closed.error && <p className="error-message" role="alert">未能读取已关闭游戏，本次仍显示全部游戏。</p>}
    <div className={board ? '' : 'panel'}>
      <Result result={hosted && !closed.data && !closed.error ? {} : tasks}>{rows => <TaskView
        tasks={game ? rows : rows.filter(task => (!task.game_id || !hidden.has(task.game_id)) &&
          (!selected.size || (task.game_id !== null && selected.has(task.game_id))))}
        board={board} global={!game} open={open} revision={revision} refresh={refresh} game={game} />}</Result>
    </div>
  </>
}
