import { useEffect, useRef, useState } from 'react'
import { History, Pencil, RefreshCw } from 'lucide-react'
import type { Platform, SyncJob } from '../../shared/model'
import { api, useData } from './api'
import { MetricsEditor } from './metrics-editor'
import { sortTableRows, type TableSort } from './table-sort'
import { Field, OperationsDialog, Panel, Result, Select, Table } from './ui'

const statusLabels = {
  pending: '待同步', running: '同步中', success: '成功', failed: '失败', partial_failed: '部分失败',
}
const statusTones = { pending: 'slate', running: 'blue', success: 'green', failed: 'red', partial_failed: 'amber' }
const timeFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Shanghai' })

function syncTimestamp(value: string) {
  const timestamp = Date.parse(value.includes('T') ? value : value.replace(' ', 'T') + 'Z')
  return Number.isNaN(timestamp) ? null : timestamp
}

function time(value: string) {
  const timestamp = syncTimestamp(value)
  return timestamp === null ? value : timeFormat.format(timestamp)
}

function syncScope(job: SyncJob) {
  return job.platforms.map(platform => platform.platform_name).join('、') || job.platform_id || '全部'
}

function syncSortValue(job: SyncJob, key: string) {
  switch (key) {
    case 'started_at': return syncTimestamp(job.started_at)
    case 'scope': return syncScope(job)
    case 'status': return statusLabels[job.status]
  }
}

function SyncBadge({ status }: { status: keyof typeof statusLabels }) {
  return <span className={'badge ' + statusTones[status]}>{statusLabels[status]}</span>
}

type Scope = { platform?: string; game?: string }

export function useOperations(revision: number, refresh: () => void) {
  const [dialog, setDialog] = useState<'sync' | 'metrics'>()
  const [scope, setScope] = useState<Scope>({})
  const [job, setJob] = useState<SyncJob>()
  const [activeId, setActiveId] = useState('')
  const [historyId, setHistoryId] = useState('')
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState('')
  const [logRequests, setLogRequests] = useState(0)
  const refreshRef = useRef(refresh)
  const logs = useData<SyncJob[]>('/sync/logs?limit=20', revision + logRequests)
  const recent = logs.data?.[0]
  const recentIsNewer = recent && job && recent.id !== job.id &&
    (recent.started_at > job.started_at || logs.data?.some(item => item.id === job.id))
  const latest = recentIsNewer && !activeId ? recent : job ?? recent
  const runningId = activeId || (latest?.status === 'running' ? latest.id : '')
  const busy = starting || Boolean(runningId)

  useEffect(() => { refreshRef.current = refresh }, [refresh])
  useEffect(() => {
    if (!runningId) return
    let stop = false
    let timer = 0
    async function poll() {
      try {
        const next = await api<SyncJob>('/sync/status/' + encodeURIComponent(runningId))
        if (stop) return
        setError('')
        setJob(next)
        if (next.status !== 'running') {
          setActiveId('')
          refreshRef.current()
          return
        }
      } catch (failure) {
        if (stop) return
        setError('暂时无法查询同步进度，正在重试。' + (failure instanceof Error ? failure.message : ''))
      }
      timer = window.setTimeout(poll, 900)
    }
    void poll()
    return () => { stop = true; window.clearTimeout(timer) }
  }, [runningId])

  function openSync(nextScope?: Scope) {
    if (nextScope && !busy) setScope(nextScope)
    setHistoryId('')
    setLogRequests(value => value + 1)
    setDialog('sync')
  }
  function openMetrics(nextScope: Scope = {}) { setScope(nextScope); setDialog('metrics') }
  async function trigger(nextScope: Scope = {}) {
    if (busy) return
    setStarting(true)
    setError('')
    setScope(nextScope)
    openSync()
    try {
      const { job_id } = await api<{ job_id: string }>('/sync/trigger', 'POST',
        { platform_id: nextScope.platform ?? 'all', game_id: nextScope.game || null })
      setActiveId(job_id)
    } catch (failure) { setError(failure instanceof Error ? failure.message : '无法启动同步') }
    finally { setStarting(false) }
  }
  function close() { setDialog(undefined) }

  const displayed = historyId && historyId !== latest?.id ? logs.data?.find(item => item.id === historyId) : latest
  return {
    busy, latest, error, trigger, openSync, openMetrics,
    overlay: dialog === 'sync'
      ? <SyncDialog job={displayed} logs={logs} starting={starting || Boolean(activeId && latest?.id !== activeId)}
          busy={busy} error={error} revision={revision} select={setHistoryId} close={close} trigger={trigger} scope={scope}
          openMetrics={() => openMetrics({ ...scope, platform: displayed?.platforms.find(item => item.status === 'failed')?.platform_id ?? scope.platform })} />
      : dialog === 'metrics' ? <MetricsEditor close={close} refresh={refresh} revision={revision} scope={scope} /> : null,
  }
}

export type Operations = ReturnType<typeof useOperations>

export function OperationsActions({ ops, scope, compact }: { ops: Operations; scope?: Scope; compact?: boolean }) {
  return <div className="operations-actions">
    {!compact && <button type="button" className="button secondary" onClick={() => ops.openMetrics(scope)}>
      <Pencil />手动补录 / CSV 导入
    </button>}
    <button type="button" className="button secondary" onClick={() => ops.openSync(scope ?? {})}><History />同步日志</button>
    <button type="button" className="button primary" onClick={() => ops.busy ? ops.openSync() : void ops.trigger()}>
      <RefreshCw className={ops.busy ? 'sync-spin' : undefined} />{ops.busy ? '同步中' : '一键更新全部数据'}
    </button>
  </div>
}

export function OperationsStatus({ ops }: { ops: Operations }) {
  const { latest, error, busy } = ops
  const failed = latest?.platforms.filter(platform => platform.status === 'failed') ?? []
  return <>
    {latest && <p className="muted" aria-live="polite">最近同步 · {time(latest.finished_at ?? latest.started_at)} · {statusLabels[latest.status]}
      {latest.mode === 'reference' ? ' · 示例回放' : ''}</p>}
    {!latest && !busy && <p className="muted">最近同步 · 暂无记录</p>}
    {(failed.length > 0 || error) && <div className="error-message" role="status">
      {error && <p>{error}</p>}
      {failed.map(platform => <p key={platform.platform_id}><strong>{platform.platform_name}</strong> · {platform.errors[0]}</p>)}
      {failed.length > 0 && <button type="button" className="text-link" onClick={() => ops.openSync()}>查看同步详情</button>}
    </div>}
  </>
}

function SyncDialog({ job, logs, starting, busy, error, close, select, openMetrics, revision, trigger, scope }: {
  job?: SyncJob; logs: { data?: SyncJob[]; error?: string }; starting: boolean; busy: boolean; error: string
  close: () => void; select: (id: string) => void; openMetrics: () => void; revision: number
  trigger: (scope: Scope) => Promise<void>; scope: Scope
}) {
  const platforms = useData<Platform[]>('/platforms', revision)
  const options = platforms.data?.filter(platform => platform.enabled) ?? []
  const [platform, setPlatform] = useState(scope.platform ?? '')
  const [sort, setSort] = useState<TableSort | null>(null)
  const selected = options.some(item => item.id === platform) ? platform : options[0]?.id ?? ''
  return <OperationsDialog title="同步日志" close={close}>
    <div className="operations-body">
      <div className="operations-actions">
        <Field label="按平台同步"><Select value={selected} onChange={event => setPlatform(event.target.value)}
          options={options.map(item => ({ value: item.id, label: item.name }))} disabled={!options.length || busy} /></Field>
        <button type="button" className="button secondary" disabled={!selected || busy}
          onClick={() => void trigger({ platform: selected, game: scope.game })}><RefreshCw />更新所选平台</button>
      </div>
      {error && <p className="error-message" role="alert">{error}</p>}
      {platforms.error && <p className="error-message" role="alert">{platforms.error}</p>}
      {starting ? <p className="sync-starting" role="status"><RefreshCw className="sync-spin" size={16} />正在启动同步…</p>
        : job && <section className="operations-section">
          <div className="operations-heading"><h3>同步进度 <SyncBadge status={job.status} /></h3>
            <span className="muted">已处理 {job.progress.completed} / {job.progress.total} 个平台</span></div>
          {job.progress.total > 0 && <progress className="sync-progress" aria-label="同步进度" value={job.progress.completed} max={job.progress.total} />}
          {job.mode === 'reference' && <p className="muted">参考采集器 · 回放本地示例快照</p>}
          {job.message && <p role="status" className="muted">{job.message}</p>}
          <ul className="sync-platforms">{job.platforms.map(item => <li key={item.platform_id}>
            <div className="operations-heading"><strong>{item.status === 'running' && <RefreshCw className="sync-spin" size={14} />}{item.platform_name}</strong>
              <SyncBadge status={item.status} /></div>
            <p className="muted">写入 {item.ingested} 条{!item.note && item.skipped > 0 ? ` · 保留已有数据 ${item.skipped} 条` : ''}</p>
            {item.note && <p className="muted">{item.note}</p>}
            {item.errors.map((detail, index) => <p key={index} className="sync-error">{detail}</p>)}
          </li>)}</ul>
        </section>}
      <Panel title="历史任务"><Result result={logs}>{items => <Table columns={[
        { label: '任务时间', sortKey: 'started_at' },
        { label: '采集范围', sortKey: 'scope', firstDirection: 'ascending' },
        { label: '结果', sortKey: 'status', firstDirection: 'ascending' }, '操作',
      ]} sort={{ current: sort, onChange: setSort }}
        empty={!items.length ? '暂无同步记录' : undefined}>
        {sortTableRows(items, sort, syncSortValue).map(item => <tr key={item.id}>
          <td>{time(item.started_at)}</td><td>{syncScope(item)}</td>
          <td><SyncBadge status={item.status} /></td>
          <td><button type="button" className="text-link" onClick={() => select(item.id)} aria-pressed={job?.id === item.id}>查看明细</button></td>
        </tr>)}
      </Table>}</Result></Panel>
    </div>
    <footer><button type="button" className="button primary" onClick={openMetrics}>手动补录 / CSV 导入</button></footer>
  </OperationsDialog>
}
