import { useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ChartNoAxesCombined, ClipboardList, Gamepad2, LayoutDashboard, Settings, Target } from 'lucide-react'
import { isHostedSite, restoreSiteRoute } from './api'
import { AnalyticsPage } from './analytics'
import { DashboardPage } from './dashboard'
import { GameDetail, GamesPage } from './games'
import { GoalsPage } from './goals'
import { useOperations } from './operations'
import { PlatformsPage } from './platforms'
import { TaskSection } from './tasks'
import { Modal } from './ui'
import type { Editor } from './ui'
import './styles.css'

const nav = [
  { id: 'dashboard', label: '总览仪表盘', icon: LayoutDashboard },
  { id: 'analytics', label: '数据中心', icon: ChartNoAxesCombined },
  { id: 'games', label: '游戏管理', icon: Gamepad2 },
  { id: 'tasks', label: '待办中心', icon: ClipboardList },
  { id: 'goals', label: '目标管理', icon: Target },
  { id: 'platforms', label: '平台配置', icon: Settings },
] as const

function App() {
  const [hash, setHash] = useState(location.hash)
  const [revision, setRevision] = useState(0)
  const [editor, setEditor] = useState<Editor>()
  useEffect(() => {
    const route = () => { setHash(location.hash); window.scrollTo(0, 0) }
    window.addEventListener('hashchange', route)
    return () => window.removeEventListener('hashchange', route)
  }, [])
  const [, section, gameId, tab] = hash.split('?')[0].replace(/^#/, '').split('/')
  const current = nav.find(item => item.id === section) ?? nav[0]
  useEffect(() => { document.title = current.label + ' · 游戏管理工作台' }, [current.label])
  const refresh = useCallback(() => setRevision(value => value + 1), [])
  const replaceHash = (next: string) => { window.history.replaceState(null, '', next); setHash(next) }
  const ops = useOperations(revision, refresh)
  const props = { revision, open: setEditor, refresh }
  return <>
    <aside className="sidebar">
      <a className="brand" href="#/dashboard"><span className="brand-icon"><Gamepad2 size={23} /></span><span>游戏管理工作台</span></a>
      <nav aria-label="主导航">{nav.map(({ id, label, icon: Icon }) => (
        <a key={id} href={'#/' + id} title={label} className={current.id === id ? 'active' : ''} aria-current={current.id === id ? 'page' : undefined}>
          <Icon size={18} /><span>{label}</span>
        </a>
      ))}</nav>
    </aside>
    <div className="shell">
      <header className="topbar"><span>{current.label}</span><span className="local"><span className="status-dot" />{isHostedSite() ? '私有工作台' : '本地工作台'}</span></header>
      <main className="content">
        {current.id === 'dashboard' && <DashboardPage {...props} ops={ops} />}
        {current.id === 'analytics' && <AnalyticsPage revision={revision} ops={ops} hash={hash} replaceHash={replaceHash} />}
        {current.id === 'games' && (gameId ? <GameDetail key={gameId} id={encodeURIComponent(gameId)} tab={tab ?? 'versions'}
          versionPlatform={new URLSearchParams(hash.split('?')[1]).get('platform')} replaceHash={replaceHash} {...props} /> : <GamesPage {...props} />)}
        {current.id === 'tasks' && <TaskSection {...props} />}
        {current.id === 'goals' && <GoalsPage {...props} />}
        {current.id === 'platforms' && <PlatformsPage {...props} />}
      </main>
    </div>
    {ops.overlay}
    {editor && <Modal title={editor.title} danger={editor.danger} confirm={editor.confirm ?? (editor.danger ? '确认删除' : '保存')} close={() => setEditor(undefined)}
      submit={async data => { await editor.save(data); props.refresh() }}>{editor.fields}</Modal>}
  </>
}

restoreSiteRoute()
createRoot(document.getElementById('root')!).render(<App />)
