import { useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode, SelectHTMLAttributes } from 'react'
import { ArrowDown, ArrowUp, ChevronsUpDown, Pencil, Trash2, X } from 'lucide-react'
import { rememberSiteRoute, signInRequired, siteSignInPath } from './api'
import type { SortDirection, TableSort } from './table-sort'

const tones: Record<string, string> = {
  operating: 'green', developing: 'blue', maintenance: 'amber', retired: 'slate',
  live: 'green', reviewing: 'blue', pending: 'amber', rejected: 'red',
  planned: 'amber', released: 'green', todo: 'slate', doing: 'blue', done: 'green',
  high: 'red', medium: 'amber', low: 'slate',
}
export const number = new Intl.NumberFormat('zh-CN')
export const decimal = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })
export function badge(key: string, labels: Record<string, string>) {
  return <span className={'badge ' + (tones[key] ?? 'slate')}>{labels[key] ?? key}</span>
}

export function Select({ options, ...props }: SelectHTMLAttributes<HTMLSelectElement> & {
  options: Record<string, string> | Array<{ value: string; label: string }>
}) {
  const items = Array.isArray(options) ? options : Object.entries(options).map(([value, label]) => ({ value, label }))
  return <select {...props}>{items.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}</select>
}

export function Field({ label, children, wide = false }: { label: string; children: ReactNode; wide?: boolean }) {
  return <label className={wide ? 'field wide' : 'field'}><span>{label}</span>{children}</label>
}

export function Header({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return <div className="page-heading"><div><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>{actions}</div>
}

export function Panel({ title, action, children }: { title?: string; action?: ReactNode; children: ReactNode }) {
  return <section className="panel">
    {(title || action) && <div className="panel-heading"><h2>{title}</h2>{action}</div>}
    {children}
  </section>
}

type TableColumn = string | { label: string; sortKey: string; firstDirection?: SortDirection }

export function Table({ columns, children, empty, sort, summary }: {
  columns: readonly TableColumn[]; children: ReactNode; empty?: string
  sort?: { current: TableSort | null; onChange: (value: TableSort) => void }
  summary?: ReactNode
}) {
  return <div className="table-scroll"><table><thead><tr>{columns.map((column, index) => {
    if (typeof column === 'string') return <th key={index} scope="col">{column}</th>
    if (!sort) return <th key={index} scope="col">{column.label}</th>

    const direction = sort.current?.key === column.sortKey ? sort.current.direction : undefined
    const next = direction === 'ascending' ? 'descending' : direction === 'descending' ? 'ascending' : column.firstDirection ?? 'descending'
    const Icon = direction === 'ascending' ? ArrowUp : direction === 'descending' ? ArrowDown : ChevronsUpDown
    return <th key={index} scope="col" aria-sort={direction} className="sortable-column">
      <button type="button" className="table-sort-button" title={'按' + column.label + (next === 'ascending' ? '升序' : '降序')}
        onClick={() => sort.onChange({ key: column.sortKey, direction: next })}>
        {column.label}<Icon aria-hidden="true" size={14} />
      </button>
    </th>
  })}</tr></thead><tbody>{empty
    ? <tr><td colSpan={columns.length}><div role="status" className="empty">{empty}</div></td></tr>
    : <>{summary}{children}</>}</tbody></table></div>
}

export function Result<T>({ result, children }: {
  result: { data?: T; error?: string }; children: (data: T) => ReactNode
}) {
  if (result.error) return <div className="error-message" role="alert">{result.error}{result.error === signInRequired && <> <a href={siteSignInPath()} target="_top" onClick={rememberSiteRoute}>重新登录</a></>}</div>
  if (result.data === undefined) return <div className="empty" role="status">正在加载…</div>
  return children(result.data)
}

export function RowActions({ name, edit, remove }: { name: string; edit: () => void; remove: () => void }) {
  return <div className="row-actions">
    <button type="button" className="icon-button" aria-label={'编辑' + name} title={'编辑' + name} onClick={edit}><Pencil /></button>
    <button type="button" className="icon-button danger-text" aria-label={'删除' + name} title={'删除' + name} onClick={remove}><Trash2 /></button>
  </div>
}

export function Modal({ title, close, submit, children, confirm = '保存', danger = false }: {
  title: string; close: () => void; submit: (data: FormData) => Promise<unknown>;
  children: ReactNode; confirm?: string; danger?: boolean
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { dialog.current?.showModal() }, [])
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const data = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    try { await submit(data); close() }
    catch (failure) {
      setError(failure instanceof Error ? failure.message : '保存失败')
      setBusy(false)
    }
  }
  return <dialog ref={dialog} aria-labelledby="dialog-title" onCancel={event => { event.preventDefault(); if (!busy) close() }}>
    <form onSubmit={save}>
      <div className="modal-heading"><h2 id="dialog-title">{title}</h2>
        <button type="button" className="icon-button" aria-label="关闭" onClick={close} disabled={busy}><X /></button>
      </div>
      <div className="modal-body">{children}{error && <p role="alert" className="error-message wide">{error}</p>}</div>
      <footer><button type="button" className="button secondary" onClick={close} disabled={busy}>取消</button>
        <button className={'button ' + (danger ? 'danger' : 'primary')} disabled={busy}>{busy ? '处理中…' : confirm}</button></footer>
    </form>
  </dialog>
}

export interface Editor {
  title: string
  fields: ReactNode
  save: (data: FormData) => Promise<unknown>
  danger?: boolean
  confirm?: string
}

export type OpenEditor = (editor: Editor) => void
export const fields = (data: FormData) => Object.fromEntries(Array.from(
  data.entries(), ([key, value]) => [key, typeof value === 'string' && !value.trim() ? null : value],
))
export const removeEditor = (title: string, text: string, save: () => Promise<unknown>): Editor =>
  ({ title, fields: <p className="wide">{text}</p>, save, danger: true })

export function OperationsDialog({ title, close, busy, children }: {
  title: string; close: () => void; busy?: boolean; children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current?.showModal() }, [])
  return <dialog ref={ref} className="operations-dialog" aria-labelledby="operations-title"
    onCancel={event => { event.preventDefault(); if (!busy) close() }}>
    <div className="modal-heading"><h2 id="operations-title">{title}</h2>
      <button type="button" className="icon-button" onClick={close} disabled={busy} aria-label="关闭"><X /></button>
    </div>
    {children}
  </dialog>
}

