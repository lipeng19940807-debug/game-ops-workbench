import { useEffect, useId, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import type { Game } from '../../shared/model'

export type TaskGameOption = { key: string; label: string; ids: string[]; search: string[] }

const normalize = (text: string) => text.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
const allGames: TaskGameOption = { key: '', label: '全部游戏', ids: [], search: ['全部游戏'] }

export function taskGameOptions(games: Game[]): TaskGameOption[] {
  const options = new Map<string, TaskGameOption>()
  for (const game of games) {
    const key = normalize(game.name)
    const existing = options.get(key)
    if (existing) {
      existing.ids.push(game.id)
      existing.search.push(game.slug)
    } else options.set(key, { key, label: game.name, ids: [game.id], search: [game.name, game.slug] })
  }
  return [allGames, ...options.values()]
}

export function TaskGameFilter({ options, value, onChange }: {
  options: TaskGameOption[]; value: string; onChange: (key: string) => void
}) {
  const id = useId()
  const root = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const scrollTarget = useRef<HTMLLIElement>(null)
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [active, setActive] = useState(-1)
  const selected = options.find(option => option.key === value) ?? allGames
  const terms = normalize(search).split(' ').filter(Boolean)
  const matches = options.filter(option => terms.every(term => option.search.some(label => normalize(label).includes(term))))
  const optionId = (index: number) => id + '-option-' + index

  function dismiss() {
    setOpen(false)
    setSearch('')
    setActive(-1)
  }
  function show() {
    setOpen(true)
    setActive(-1)
  }
  function choose(option: TaskGameOption) {
    onChange(option.key)
    dismiss()
  }
  useEffect(() => {
    if (!open) return
    function onOutside(event: PointerEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target)) dismiss()
    }
    document.addEventListener('pointerdown', onOutside)
    return () => document.removeEventListener('pointerdown', onOutside)
  }, [open])
  useEffect(() => { scrollTarget.current?.scrollIntoView({ block: 'nearest' }) }, [active])

  return <div ref={root} className="task-game-filter">
    <label htmlFor={id}>游戏</label>
    <div className="task-game-combo">
      <input id={id} ref={input} role="combobox" type="text" autoComplete="off"
        aria-expanded={open} aria-controls={open ? id + '-options' : undefined} aria-autocomplete="list"
        aria-activedescendant={open && matches[active] ? optionId(active) : undefined}
        placeholder={open ? '输入游戏名称或标识' : selected.label}
        value={open ? search : selected.label}
        onFocus={show} onClick={() => { if (!open) show() }}
        onChange={event => { setOpen(true); setSearch(event.target.value); setActive(-1) }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return
          if (event.key === 'Tab') { dismiss(); return }
          if (event.key === 'Escape' && open) { event.preventDefault(); dismiss(); return }
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            if (!open) setOpen(true)
            if (matches.length) setActive(previous => event.key === 'ArrowDown'
              ? Math.min(previous + 1, matches.length - 1)
              : previous <= 0 ? matches.length - 1 : previous - 1)
          } else if (event.key === 'Enter' && open && matches.length) {
            event.preventDefault()
            choose(matches[active] ?? matches[0])
          }
        }} />
      <button type="button" className="task-game-chevron" tabIndex={-1} aria-label={open ? '收起游戏选项' : '展开游戏选项'}
        onMouseDown={event => event.preventDefault()}
        onClick={() => { if (open) dismiss(); else { input.current?.focus(); show() } }}><ChevronDown aria-hidden="true" /></button>
      {open && <div className="task-game-options">
        <ul id={id + '-options'} role="listbox" aria-label="游戏候选">{matches.map((item, index) =>
          <li key={item.key} id={optionId(index)} ref={index === active ? scrollTarget : undefined} role="option"
            aria-selected={item.key === value} data-active={index === active || (active === -1 && (search ? index === 0 : item.key === value))}
            onMouseDown={event => event.preventDefault()} onClick={() => choose(item)}>{item.label}</li>)}</ul>
        {!matches.length && <div className="task-game-empty" role="status">未找到匹配的游戏</div>}
      </div>}
    </div>
  </div>
}
