import { useState } from 'react'
import type { FormEvent } from 'react'
import type { CsvPreview, Game, Platform } from '../../shared/model'
import { metricKeys, metricLabels } from '../../shared/model'
import { api, query, useData } from './api'
import { sortTableRows, type TableSort } from './table-sort'
import { Field, OperationsDialog, Panel, Result, Select, Table } from './ui'

type Mode = 'manual' | 'csv'
const chinaDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' })
const inputLabels = { ...metricLabels, d1_retention: '次日留存（%）', avg_playtime_sec: '平均游戏时长（秒）' }

type Snapshot = Partial<Record<typeof metricKeys[number] | 'revenue_cny', number | null>> & {
  currency?: string
  is_final?: boolean
  extra_metrics?: Record<string, unknown> | null
}

export function MetricsEditor({ close, refresh, revision, scope }: {
  close: () => void; refresh: () => void; revision: number; scope: { platform?: string; game?: string }
}) {
  const [mode, setMode] = useState<Mode>('manual')
  const [busy, setBusy] = useState(false)
  const games = useData<Game[]>('/games', revision)
  const platforms = useData<Platform[]>('/platforms', revision)
  return <OperationsDialog title="手动补录 / CSV 导入" close={close} busy={busy}>
    <div className="operations-tabs">
      <div className="segmented" role="group" aria-label="数据录入方式">
        <button type="button" aria-pressed={mode === 'manual'} disabled={busy} onClick={() => setMode('manual')}>手动补录</button>
        <button type="button" aria-pressed={mode === 'csv'} disabled={busy} onClick={() => setMode('csv')}>CSV 导入</button>
      </div>
    </div>
    <Result result={games}>{gameRows => <Result result={platforms}>{platformRows =>
      mode === 'manual'
        ? <ManualEditor games={gameRows} platforms={platformRows} scope={scope} close={close} refresh={refresh}
            busy={busy} setBusy={setBusy} revision={revision} />
        : <CsvEditor games={gameRows} platforms={platformRows} close={close} refresh={refresh} busy={busy} setBusy={setBusy} />
    }</Result>}</Result>
  </OperationsDialog>
}

type EditorProps = {
  games: Game[]; platforms: Platform[]; close: () => void; refresh: () => void
  busy: boolean; setBusy: (value: boolean) => void
}

function ManualEditor({ games, platforms, scope, close, refresh, busy, setBusy, revision }: EditorProps & {
  scope: { platform?: string; game?: string }; revision: number
}) {
  const [game, setGame] = useState(scope.game ?? '')
  const [platform, setPlatform] = useState(scope.platform ?? '')
  const [date, setDate] = useState(chinaDate.format(new Date()))
  const activeGame = games.find(item => item.id === game) ?? games[0]
  const activePlatform = platforms.find(item => item.id === platform)
    ?? platforms.find(item => activeGame?.platforms.some(binding => binding.platform_id === item.id)) ?? platforms[0]
  const gameId = activeGame?.id ?? ''
  const platformId = activePlatform?.id ?? ''
  const identity = gameId && platformId && date ? { game_id: gameId, platform_id: platformId, stat_date: date } : null
  const path = identity ? '/metrics/manual' + query(identity) : ''
  const existing = useData<{ record: Snapshot | null }>(path, revision)
  return <>
    <div className="operations-body manual-top">
      <Field label="游戏"><Select value={gameId} options={games.map(item => ({ value: item.id, label: item.name }))}
        onChange={event => setGame(event.target.value)} disabled={busy} /></Field>
      <Field label="平台"><Select value={platformId} options={platforms.map(item => ({ value: item.id, label: item.name }))}
        onChange={event => setPlatform(event.target.value)} disabled={busy} /></Field>
      <Field label="统计日期"><input aria-label="统计日期" type="date" required value={date} onChange={event => setDate(event.target.value)} disabled={busy} /></Field>
    </div>
    {identity && activePlatform
      ? <Result result={existing}>{data => <ManualFields key={path} existing={data.record} identity={identity} platform={activePlatform}
          close={close} refresh={refresh} busy={busy} setBusy={setBusy} />}</Result>
      : <p className="empty">请选择游戏、平台和统计日期</p>}
  </>
}

function numberValue(data: FormData, key: string) {
  const value = data.get(key)
  return typeof value === 'string' && value.trim() ? Number(value) : null
}

function ManualFields({ existing, identity, platform, close, refresh, busy, setBusy }: {
  existing: Snapshot | null; identity: Record<string, string>; platform: Platform;
  close: () => void; refresh: () => void; busy: boolean; setBusy: (value: boolean) => void
}) {
  const [isFinal, setIsFinal] = useState(existing?.is_final ?? identity.stat_date < chinaDate.format(new Date()))
  const [error, setError] = useState('')
  const extras = existing?.extra_metrics ?? {}
  const extensions = [...new Map(platform.kpi_rules
    .filter(rule => ![...metricKeys, 'revenue_cny'].some(key => key === rule.metric_key) &&
      (extras[rule.metric_key] == null || typeof extras[rule.metric_key] === 'number'))
    .map(rule => [rule.metric_key, rule])).values()]
  const custom = Object.fromEntries(Object.entries(extras).filter(([key]) => !extensions.some(rule => rule.metric_key === key)))
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    setError('')
    setBusy(true)
    try {
      const extraText = String(data.get('extra_metrics')).trim()
      let extra: Record<string, unknown> = {}
      if (extraText) {
        let parsed: unknown
        try { parsed = JSON.parse(extraText) }
        catch { throw new Error('自定义指标必须是有效的 JSON 对象') }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('自定义指标必须是 JSON 对象')
        extra = parsed as Record<string, unknown>
      }
      const extensionValues = Object.fromEntries(extensions.flatMap(rule => {
        const value = numberValue(data, 'ext:' + rule.metric_key)
        return value === null ? [] : [[rule.metric_key, value]]
      }))
      const metrics = Object.fromEntries(metricKeys.map(key => [key, numberValue(data, key)]))
      const revenueCny = numberValue(data, 'revenue_cny')
      const currency = String(data.get('currency')).trim().toUpperCase()
      const changed = metrics.revenue !== existing?.revenue || currency !== existing?.currency
      await api('/metrics/manual', 'POST', {
        ...identity, ...metrics, currency, is_final: isFinal, extra_metrics: { ...extra, ...extensionValues },
        revenue_cny: changed && revenueCny === existing?.revenue_cny ? undefined : revenueCny,
      })
      refresh()
      close()
    } catch (failure) { setError(failure instanceof Error ? failure.message : '保存失败') }
    finally { setBusy(false) }
  }

  return <form onSubmit={save}>
    <div className="operations-body">
      <div className="operations-heading">
        <p className="muted">{existing ? '已载入该日记录，可直接修改' : '该日暂无记录'}</p>
        <label className="inline-field"><input type="checkbox" checked={isFinal} onChange={event => setIsFinal(event.target.checked)} disabled={busy} />已完结</label>
      </div>
      <div className="metric-field-groups">
        <Panel title="通用指标"><div className="metric-fields">
          {metricKeys.map(key => <Field key={key} label={inputLabels[key]}>
            <input name={key} type="number" disabled={busy || (key === 'estimated_dau' && isFinal)}
              min={key === 'revenue' ? undefined : 0} max={key === 'd1_retention' ? 100 : undefined}
              step={['impressions', 'dau', 'estimated_dau', 'avg_playtime_sec'].includes(key) ? 1 : 'any'}
              placeholder={key === 'estimated_dau' && !isFinal ? '留空自动估算' : undefined} defaultValue={existing?.[key] ?? ''} />
          </Field>)}
          <Field label="币种"><input name="currency" defaultValue={existing?.currency ?? platform.currency} pattern="[A-Za-z]{3}" maxLength={3} required disabled={busy} /></Field>
          <Field label="折合人民币"><input name="revenue_cny" type="number" step="any" placeholder="留空按汇率折算" defaultValue={existing?.revenue_cny ?? ''} disabled={busy} /></Field>
        </div></Panel>
        <Panel title="平台扩展指标"><div className="metric-fields">
          {extensions.map(rule => <Field key={rule.metric_key} label={rule.metric_label + (rule.unit ? '（' + rule.unit + '）' : '')}>
            <input type="number" step="any" name={'ext:' + rule.metric_key} defaultValue={Number.isFinite(extras[rule.metric_key]) ? Number(extras[rule.metric_key]) : ''} disabled={busy} />
          </Field>)}
          <Field label="自定义指标（JSON）"><textarea name="extra_metrics" rows={4} spellCheck={false} disabled={busy}
            placeholder='{"ecpm": 32.5}' defaultValue={Object.keys(custom).length ? JSON.stringify(custom, null, 2) : ''} /></Field>
        </div></Panel>
      </div>
      {error && <p role="alert" className="error-message">{error}</p>}
    </div>
    <footer><button type="button" className="button secondary" onClick={close} disabled={busy}>取消</button>
      <button type="submit" className="button primary" disabled={busy}>{busy ? '保存中…' : '保存'}</button></footer>
  </form>
}

function CsvEditor({ games, platforms, close, refresh, busy, setBusy }: EditorProps) {
  const [csv, setCsv] = useState('')
  const [result, setResult] = useState<CsvPreview>()
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const [recordSort, setRecordSort] = useState<TableSort | null>(null)
  const [errorSort, setErrorSort] = useState<TableSort | null>(null)
  const gameNames = new Map(games.map(game => [game.id, game.name]))
  const platformNames = new Map(platforms.map(platform => [platform.id, platform.name]))
  const today = chinaDate.format(new Date())
  const firstPlatform = platforms.find(platform => platform.id === games[0]?.platforms[0]?.platform_id) ?? platforms[0]
  function recordSortValue(record: CsvPreview['records'][number], key: string) {
    switch (key) {
      case 'row': return record.row
      case 'stat_date': return record.stat_date
      case 'game_id': return gameNames.get(record.game_id) ?? record.game_id
      case 'platform_id': return platformNames.get(record.platform_id) ?? record.platform_id
      default: {
        const metric = metricKeys.find(metric => metric === key)
        return metric && record.metrics[metric]
      }
    }
  }
  function update(text: string) {
    setCsv(text)
    setResult(undefined)
    setSaved(false)
    setError('')
    setRecordSort(null)
    setErrorSort(null)
  }
  async function submit(preview: boolean) {
    setBusy(true)
    setError('')
    try {
      const reply = await api<CsvPreview>('/metrics/import-csv', 'POST', { csv, preview })
      setResult(reply)
      setSaved(!preview)
      if (reply.ingested) refresh()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'CSV 处理失败')
      if (preview) setResult(undefined)
    } finally { setBusy(false) }
  }
  return <>
    <div className="operations-body">
      <div className="operations-heading">
        <button type="button" className="button secondary" disabled={busy || !games.length || !firstPlatform} onClick={() => update([
          'game_slug,platform_id,stat_date,is_final,impressions,dau,estimated_dau,d1_retention,revenue,currency,rating,avg_playtime_sec,extra_metrics',
          `${games[0].slug},${firstPlatform!.id},${today},false,1000,150,,35.2,42.5,${firstPlatform!.currency},8.5,600,"{""share_rate"": 5.4}"`,
        ].join('\n'))}>填入示例 CSV</button>
        <button type="button" className="button secondary" onClick={() => void submit(true)} disabled={busy || !csv.trim()}>预览</button>
      </div>
      <Field label="CSV 文本"><textarea className="csv-input" value={csv} onChange={event => update(event.target.value)} rows={5}
        spellCheck={false} disabled={busy} placeholder="粘贴含表头的 CSV，最多 500 行" /></Field>
      {error && <p role="alert" className="error-message">{error}</p>}
      {result && <>
        <p role="status">{saved ? `已导入 ${result.ingested} 行` : `预览结果 · ${result.valid} 行有效`}
          {result.errors.length > 0 && ` · ${result.errors.length} 行有错误`}</p>
        {!saved && result.records.length > 0 && <Panel title={`有效行（${result.valid}）`}><Table columns={[
          { label: '行号', sortKey: 'row', firstDirection: 'ascending' },
          { label: '日期', sortKey: 'stat_date', firstDirection: 'ascending' },
          { label: '游戏', sortKey: 'game_id', firstDirection: 'ascending' },
          { label: '平台', sortKey: 'platform_id', firstDirection: 'ascending' },
          ...metricKeys.map(key => ({ label: inputLabels[key], sortKey: key })),
        ]} sort={{ current: recordSort, onChange: setRecordSort }}>
          {sortTableRows(result.records, recordSort, recordSortValue).map(record => <tr key={record.row}>
            <td>{record.row}</td><td>{record.stat_date}</td><td>{gameNames.get(record.game_id) ?? record.game_id}</td>
            <td>{platformNames.get(record.platform_id) ?? record.platform_id}</td>
            {metricKeys.map(key => <td key={key}>{record.metrics[key] ?? '—'}
              {key === 'revenue' && record.metrics[key] !== null ? ' ' + record.currency : ''}</td>)}
          </tr>)}
        </Table></Panel>}
        {result.errors.length > 0 && <Panel title={`错误行（${result.errors.length}）`}><Table columns={[
          { label: '行号', sortKey: 'row', firstDirection: 'ascending' },
          { label: '错误原因', sortKey: 'message', firstDirection: 'ascending' },
        ]} sort={{ current: errorSort, onChange: setErrorSort }}>
          {sortTableRows(result.errors, errorSort, (item, key) => key === 'row' ? item.row : item.message).map(item => (
            <tr key={item.index}><td>{item.row}</td><td className="sync-error">{item.message}</td></tr>
          ))}
        </Table></Panel>}
      </>}
    </div>
    <footer><button type="button" className="button secondary" disabled={busy} onClick={close}>{saved ? '关闭' : '取消'}</button>
      {!saved && <button type="button" className="button primary" disabled={busy || !result?.valid}
        onClick={() => void submit(false)}>{busy ? '处理中…' : `导入${result?.valid ? '（' + result.valid + ' 行）' : ''}`}</button>}</footer>
  </>
}
