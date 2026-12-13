import { useState } from 'react'
import { ArrowLeft, ChevronRight, ExternalLink, Plus, Search } from 'lucide-react'
import Markdown from 'react-markdown'
import { gameStates, metricKeys, metricLabels, reviewStates, versionStates } from '../../shared/model'
import type { Binding, Game, Metric, Platform, Version } from '../../shared/model'
import { api, closedGamesPath, isHostedSite, query, useData } from './api'
import { GameMetrics } from './analytics'
import { badge, decimal, Field, fields, Header, number, Panel, removeEditor, Result, RowActions, Select, Table } from './ui'
import type { Editor, OpenEditor } from './ui'
import { TaskSection } from './tasks'
import { sortTableRows, type TableSort } from './table-sort'
import { liveVersionRecord, unassignedBoard, versionBoardGroups } from './version-boards'

export interface PageProps {
  revision: number
  open: OpenEditor
  refresh: () => void
}

function gameEditor(game?: Game): Editor {
  return {
    title: game ? '编辑游戏' : '新建游戏',
    save: data => api(game ? '/games/' + game.id : '/games', game ? 'PATCH' : 'POST', fields(data)),
    fields: <>
      <Field label="游戏名称"><input name="name" required maxLength={120} defaultValue={game?.name} /></Field>
      <Field label="游戏标识"><input name="slug" required pattern="[A-Za-z0-9][A-Za-z0-9_\x2D]*" title="使用字母、数字、短横线或下划线" placeholder="例如 fog-diner" maxLength={120} defaultValue={game?.slug} /></Field>
      <Field label="状态"><Select name="status" options={gameStates} defaultValue={game?.status ?? 'developing'} /></Field>
      <Field label="当前主版本"><input name="current_version" placeholder="v1.0.0" defaultValue={game?.current_version ?? ''} /></Field>
      <Field label="简介" wide><textarea name="description" rows={4} defaultValue={game?.description ?? ''} /></Field>
    </>,
  }
}

export function GamesPage({ revision, open }: PageProps) {
  const [status, setStatus] = useState('')
  const [workbenchStatus, setWorkbenchStatus] = useState('active')
  const [platform, setPlatform] = useState('')
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<TableSort | null>(null)
  const games = useData<Game[]>('/games' + query({ status, platform_id: platform, q: search }), revision)
  const platforms = useData<Platform[]>('/platforms', revision)
  const hosted = isHostedSite()
  const closed = useData<string[]>(hosted ? closedGamesPath : '', revision)
  const closedIds = new Set(closed.data ?? [])
  function setClosed(game: Game, close: boolean) {
    const action = close ? '关闭游戏' : '恢复游戏'
    open({
      title: action, confirm: action,
      fields: <p className="wide">{close
        ? '关闭「' + game.name + '」后，它会从默认游戏列表、待办中心和今日聚焦隐藏。历史数据和待办仍可查看，不会在平台下架。'
        : '恢复「' + game.name + '」后，它会重新出现在默认游戏列表和待办中心。'}</p>,
      save: () => api(closedGamesPath + '/' + encodeURIComponent(game.id), 'PUT', { closed: close }),
    })
  }
  return <>
    <Header title="游戏管理" subtitle="管理游戏资料、发行平台和迭代计划。" />
    <Panel><div className="filters">
      {hosted && <label>工作台状态<Select options={{ active: '未关闭', closed: '已关闭', all: '全部游戏' }}
        value={workbenchStatus} onChange={e => setWorkbenchStatus(e.target.value)} /></label>}
      <label>状态<Select options={{ '': '全部状态', ...gameStates }} value={status} onChange={e => setStatus(e.target.value)} /></label>
      <label>平台<Select options={[{ value: '', label: '全部平台' }, ...(platforms.data ?? []).map(p => ({ value: p.id, label: p.name }))]}
        value={platform} onChange={e => setPlatform(e.target.value)} /></label>
      <label className="search"><Search /><input aria-label="搜索游戏" placeholder="搜索游戏名称或标识" value={search}
        onChange={e => setSearch(e.target.value)} /></label>
      <button className="button primary" onClick={() => open(gameEditor())}><Plus />新建游戏</button>
    </div></Panel>
    {closed.error && <p className="error-message" role="alert">未能读取关闭状态，请刷新后重试。</p>}
    <Panel><Result result={hosted && !closed.data && !closed.error && !games.error ? {} : games}>{items => {
      const rows = !closed.data || workbenchStatus === 'all' ? items
        : items.filter(game => closedIds.has(game.id) === (workbenchStatus === 'closed'))
      return <>
      <Table columns={[
        { label: '游戏名称', sortKey: 'name', firstDirection: 'ascending' },
        { label: '状态', sortKey: 'status', firstDirection: 'ascending' },
        { label: '主版本', sortKey: 'current_version' },
        { label: '已上架平台', sortKey: 'platforms', firstDirection: 'ascending' },
        { label: '未完成待办', sortKey: 'open_task_count' },
        '操作',
      ]} sort={{ current: sort, onChange: setSort }} empty={!rows.length ? '没有符合筛选条件的游戏' : undefined}>
        {sortTableRows(rows, sort, (game, key) => {
          if (key === 'status') return gameStates[game.status]
          if (key === 'platforms') return game.platforms.filter(p => p.review_status === 'live').map(p => p.platform_name).join('、') || null
          return game[key as 'name' | 'current_version' | 'open_task_count']
        }).map(game => <tr key={game.id}>
          <td><a className="row-title" href={'#/games/' + game.id}>{game.name}</a><small>{game.slug}</small></td>
          <td><div className="tags">{badge(game.status, gameStates)}
            {closedIds.has(game.id) && <span className="badge slate">工作台已关闭</span>}</div></td>
          <td className="version-code">{game.current_version || '—'}</td>
          <td><div className="tags">{game.platforms.filter(p => p.review_status === 'live').map(p =>
            <span key={p.platform_id} className="badge blue">{p.platform_name}</span>)}
            {!game.platforms.some(p => p.review_status === 'live') && <span className="muted">—</span>}</div></td>
          <td><a className="text-link" href={'#/games/' + game.id + '/tasks'}>{game.open_task_count} 项 <ChevronRight size={14} /></a></td>
          <td><div className="game-workbench-actions">
            {closed.data && <button type="button" className="button secondary"
              aria-label={(closedIds.has(game.id) ? '恢复游戏：' : '关闭游戏：') + game.name + '（' + game.slug + '）'}
              onClick={() => setClosed(game, !closedIds.has(game.id))}>{closedIds.has(game.id) ? '恢复游戏' : '关闭游戏'}</button>}
            <RowActions name={game.name} edit={() => open(gameEditor(game))}
            remove={() => open(removeEditor('删除游戏', `确定删除「${game.name}」及其版本、待办和数据记录？`,
              () => api('/games/' + game.id, 'DELETE')))} /></div></td>
        </tr>)}
      </Table>
      <div className="panel-footer">共 {rows.length} 款游戏</div>
      </>
    }}</Result></Panel>
  </>
}

function versionEditor(game: Game, version?: Version): Editor {
  return {
    title: version ? '编辑版本' : '新建版本',
    save: data => api(version ? '/versions/' + version.id : '/games/' + game.id + '/versions', version ? 'PATCH' : 'POST', fields(data)),
    fields: <>
      <Field label="版本号"><input name="version_code" placeholder="v1.0.0" maxLength={120} required defaultValue={version?.version_code} /></Field>
      <Field label="状态"><Select name="status" options={versionStates} defaultValue={version?.status ?? 'planned'} /></Field>
      <Field label="版本主题" wide><input name="title" defaultValue={version?.title ?? ''} /></Field>
      <Field label="计划上线日"><input type="date" name="planned_date" defaultValue={version?.planned_date ?? ''} /></Field>
      <Field label="实际发布日"><input type="date" name="released_date" defaultValue={version?.released_date ?? ''} /></Field>
      <Field label="更新日志（支持 Markdown）" wide><textarea name="changelog" rows={6} maxLength={12000} defaultValue={version?.changelog ?? ''} /></Field>
    </>,
  }
}

function bindingEditor(game: Game, platforms: Platform[], binding?: Binding): Editor {
  return {
    title: binding ? '编辑平台版本' : '绑定平台',
    save: data => {
      const { platform_id, ...payload } = fields(data)
      return api('/games/' + game.id + '/platforms/' + (binding?.platform_id ?? platform_id), 'PUT', payload)
    },
    fields: <>
      {binding
        ? <Field label="平台"><input value={binding.platform_name} readOnly /></Field>
        : <Field label="平台"><Select required name="platform_id" options={platforms.map(p => ({ value: p.id, label: p.name }))} /></Field>}
      <Field label="审核状态"><Select name="review_status" options={reviewStates} defaultValue={binding?.review_status ?? 'pending'} /></Field>
      <Field label="平台 App ID"><input name="platform_app_id" defaultValue={binding?.platform_app_id ?? ''} /></Field>
      <Field label="当前线上版本"><input name="live_version" placeholder="v1.0.0" defaultValue={binding?.live_version ?? ''} /></Field>
      <Field label="商店链接" wide><input name="store_url" type="url" placeholder="https://" defaultValue={binding?.store_url ?? ''} /></Field>
    </>,
  }
}

function versionBoardLink(game: Game, platform: string) {
  return '#/games/' + encodeURIComponent(game.id) + (platform ? '?platform=' + encodeURIComponent(platform) : '')
}

function VersionBoard({ game, revision, open, versionPlatform, replaceHash }: PageProps & {
  game: Game; versionPlatform: string | null; replaceHash: (hash: string) => void
}) {
  const versions = useData<Version[]>('/games/' + game.id + '/versions', revision)
  const platforms = useData<Platform[]>('/platforms', revision)
  const [selected, setSelected] = useState('')
  const [sort, setSort] = useState<TableSort | null>(null)
  const groups = versionBoardGroups(versions.data ?? [], game.platforms)
  const names = new Map(game.platforms.map(b => [b.platform_id, b.platform_name]))
  for (const platform of platforms.data ?? []) if (groups.has(platform.id)) names.set(platform.id, platform.name)
  const scoped = versionPlatform && (names.has(versionPlatform) || versionPlatform === unassignedBoard) ? versionPlatform : ''
  const name = names.get(scoped)
  const binding = game.platforms.find(b => b.platform_id === scoped)
  const rowsInScope = groups.get(scoped) ?? []
  const pending = rowsInScope.find(v => ['planned', 'developing', 'draft', 'reviewing', 'scheduled'].includes(v.status))
  function pick(platform: string) {
    setSelected('')
    replaceHash(versionBoardLink(game, platform))
  }
  return <>
    <nav className="version-board-tabs" aria-label="版本平台看板">
      {[['', '全部版本'], ...names, ...(groups.has(unassignedBoard) || scoped === unassignedBoard ? [[unassignedBoard, '待归类']] : [])]
        .map(([id, label]) => <button key={id} type="button" className="button secondary" aria-pressed={scoped === id}
          onClick={() => pick(id)}>{label}{versions.data && <span className="version-board-count">{id ? groups.get(id)?.length ?? 0 : versions.data.length}</span>}</button>)}
    </nav>
    <div className="version-grid">
    <Panel title={name ? name + ' · 版本时间轴' : scoped === unassignedBoard ? '待归类 · 版本时间轴' : '版本时间轴与记录'}
      action={!scoped && <button className="button primary" onClick={() => open(versionEditor(game))}><Plus />新建版本</button>}>
      {scoped === unassignedBoard && <p className="panel-note">这些记录没有明确的平台归属，或现有资料互相冲突。</p>}
      <Result result={versions}>{rows => {
        const visible = scoped ? rowsInScope : rows
        const active = visible.find(v => v.id === selected) ?? liveVersionRecord(visible, binding) ?? visible[0]
        return active ? <div className="timeline-frame">
          <ol className="timeline">{visible.map(version => <li key={version.id}>
            <button type="button" className={active.id === version.id ? 'selected' : ''} aria-pressed={active.id === version.id}
              onClick={() => setSelected(version.id)}>
              <span className="timeline-top"><strong>{version.version_code}</strong>{badge(version.status, versionStates)}</span>
              <small>{version.released_date || version.planned_date || '日期待定'}</small>
            </button>
          </li>)}</ol>
          <article className="changelog">
            <div className="changelog-heading"><div><h3>{active.version_code}{active.title ? ' · ' + active.title : ''}</h3>
              <small>{active.released_date ? '发布 ' + active.released_date : active.planned_date ? '计划 ' + active.planned_date : '日期待定'}</small></div>
              <RowActions name={active.version_code} edit={() => open(versionEditor(game, active))}
                remove={() => open(removeEditor('删除版本', `确定删除版本「${active.version_code}」？关联待办将解除该版本关联。`,
                  () => api('/versions/' + active.id, 'DELETE')))} />
            </div>
            <div className="markdown">{active.changelog ? <Markdown>{active.changelog}</Markdown> : <p className="muted">暂无更新日志</p>}</div>
          </article>
        </div> : <p className="empty">{name ? '该平台暂无独立版本记录' : scoped ? '没有待归类的版本' : '尚未创建版本'}</p>
      }}</Result>
    </Panel>
    {name ? <Panel title={name + ' · 平台信息'}>
      <dl className="version-platform-facts">
        <div><dt>线上版本</dt><dd className="version-code">{binding?.live_version || '未记录'}</dd></div>
        <div><dt>审核状态</dt><dd>{binding ? badge(binding.review_status, reviewStates) : '尚未绑定'}</dd></div>
        <div><dt>平台 App ID</dt><dd>{binding?.platform_app_id || '—'}</dd></div>
        <div><dt>待发版本</dt><dd>{pending ? <button className="text-link" type="button" onClick={() => setSelected(pending.id)}>
          {pending.version_code} {badge(pending.status, versionStates)}</button> : '暂无记录'}</dd></div>
      </dl>
      {binding?.store_url && <a className="text-link version-platform-link" href={binding.store_url} target="_blank" rel="noreferrer">
        打开平台页面 <ExternalLink size={13} /></a>}
    </Panel> : !scoped && <Panel title="平台版本矩阵" action={platforms.data?.some(p => !game.platforms.some(b => b.platform_id === p.id)) &&
      <button className="button secondary" onClick={() => open(bindingEditor(game, platforms.data!.filter(p => !game.platforms.some(b => b.platform_id === p.id))))}>
        <Plus />绑定平台
      </button>}>
      {platforms.error && <p className="error-message" role="alert">{platforms.error}</p>}
      <Table columns={[
        { label: '平台', sortKey: 'platform_name', firstDirection: 'ascending' },
        { label: '线上版本', sortKey: 'live_version' },
        { label: '审核状态', sortKey: 'review_status', firstDirection: 'ascending' },
        '操作',
      ]} sort={{ current: sort, onChange: setSort }} empty={!game.platforms.length ? '尚未绑定平台' : undefined}>
        {sortTableRows(game.platforms, sort, (binding, key) => key === 'review_status'
          ? reviewStates[binding.review_status] : binding[key as 'platform_name' | 'live_version']).map(binding => <tr key={binding.platform_id}>
          <td><button type="button" className="text-link row-title" onClick={() => pick(binding.platform_id)}>{binding.platform_name}</button>
            {binding.store_url && <a className="store-link" href={binding.store_url} target="_blank" rel="noreferrer" aria-label={'打开' + binding.platform_name + '商店'}><ExternalLink size={13} /></a>}
            {binding.platform_app_id && <small>{binding.platform_app_id}</small>}</td>
          <td className="version-code">{binding.live_version || '—'}</td>
          <td>{badge(binding.review_status, reviewStates)}</td>
          <td><RowActions name={binding.platform_name} edit={() => open(bindingEditor(game, [], binding))}
            remove={() => open(removeEditor('解除平台绑定', `确定解除「${binding.platform_name}」的平台绑定？`,
              () => api('/games/' + game.id + '/platforms/' + binding.platform_id, 'DELETE')))} /></td>
        </tr>)}
      </Table>
    </Panel>}
    </div>
  </>
}

function DailySnapshots({ game, revision }: { game: Game; revision: number }) {
  const metrics = useData<Metric[]>('/games/' + game.id + '/metrics?days=30', revision)
  const [sort, setSort] = useState<TableSort>({ key: 'stat_date', direction: 'descending' })
  const extraColumns = [
    ['store_pv', '商店浏览量'],
    ['download_requests', '下载请求量'],
    ['mini_new_devices', 'TapTap 新增设备'],
    ['sandbox_30s_sessions_utc', '沙盒 30 秒会话（UTC）'],
  ] as const
  return <Panel title="近 30 天平台数据">
    <Result result={metrics}>{rows => {
      const extra = extraColumns.filter(([key]) => rows.some(row => typeof row.extra_metrics?.[key] === 'number'))
      const columns = [
        { label: '日期', sortKey: 'stat_date' },
        { label: '平台', sortKey: 'platform_name', firstDirection: 'ascending' as const },
        { label: '统计状态', sortKey: 'is_final' },
        ...metricKeys.map(key => ({ label: metricLabels[key], sortKey: key })),
        ...extra.map(([key, label]) => ({ label, sortKey: key })),
      ]
      return <Table columns={columns} sort={{ current: sort, onChange: setSort }}
      empty={!rows.length ? '近 30 天暂无平台数据' : undefined}>
      {sortTableRows(rows, sort, (row, key) => {
        if (key === 'revenue') return row.revenue_cny ?? (row.currency === 'CNY' ? row.revenue : null)
        const value = row[key as keyof Metric] ?? row.extra_metrics?.[key]
        return typeof value === 'number' || typeof value === 'string' ? value : null
      }).map(row => <tr key={row.id}>
        <td>{row.stat_date}</td><td>{row.platform_name}</td><td><span className={'badge ' + (row.is_final ? 'slate' : 'blue')}>{row.is_final ? '已完结' : '实时'}</span></td>
        <td>{format(row.impressions)}</td><td>{format(row.dau)}</td><td>{format(row.estimated_dau)}</td>
        <td>{row.d1_retention === null ? '—' : decimal.format(row.d1_retention) + '%'}</td>
        <td>{row.revenue === null ? '—' : new Intl.NumberFormat('zh-CN', { style: 'currency', currency: row.currency }).format(row.revenue)}</td>
        <td>{row.rating === null ? '—' : decimal.format(row.rating)}</td>
        <td>{row.avg_playtime_sec === null ? '—' : `${Math.floor(row.avg_playtime_sec / 60)} 分 ${row.avg_playtime_sec % 60} 秒`}</td>
        {extra.map(([key]) => {
          const value = row.extra_metrics?.[key]
          return <td key={key}>{typeof value === 'number' ? number.format(value) : '—'}</td>
        })}
      </tr>)}
    </Table>
    }}</Result>
  </Panel>
}
const format = (value: number | null) => value === null ? '—' : number.format(value)
const tabs = [['versions', '版本规划 & 迭代记录'], ['tasks', '待办与计划'], ['metrics', '数据与考核']] as const

export function GameDetail({ id, tab, versionPlatform, replaceHash, ...props }: PageProps & {
  id: string; tab: string; versionPlatform: string | null; replaceHash: (hash: string) => void
}) {
  const game = useData<Game>('/games/' + id, props.revision)
  return <>
    <a href="#/games" className="back-link"><ArrowLeft size={16} />返回游戏列表</a>
    <Result result={game}>{current => <>
      <Header title={current.name} subtitle={current.description ?? undefined}
        actions={<button className="button secondary" onClick={() => props.open(gameEditor(current))}>编辑游戏资料</button>} />
      <div className="detail-meta">{badge(current.status, gameStates)}<span>主版本 <strong>{current.current_version || '—'}</strong></span><span>标识 {current.slug}</span></div>
      <nav className="tabs" aria-label="游戏详情">
        {tabs.map(([value, label]) => <a key={value} className={tab === value ? 'active' : ''} aria-current={tab === value ? 'page' : undefined}
          href={'#/games/' + id + (value === 'versions' ? '' : '/' + value)}>{label}</a>)}
      </nav>
      {tab === 'tasks' ? <TaskSection {...props} game={current} />
        : tab === 'metrics' ? <>
          <GameMetrics id={current.id} revision={props.revision} />
          <details className="panel snapshot-details"><summary>查看近 30 天每日快照</summary>
            <DailySnapshots game={current} revision={props.revision} />
          </details>
        </>
        : <VersionBoard key={id} game={current} versionPlatform={versionPlatform} replaceHash={replaceHash} {...props} />}
    </>}</Result>
  </>
}
