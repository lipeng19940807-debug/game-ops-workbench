import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { schema } from './schema.js'

export function calendarDate(offset = 0, now = new Date()) {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(now)
  const date = new Date(today + 'T00:00:00Z')
  date.setUTCDate(date.getUTCDate() + offset)
  return date.toISOString().slice(0, 10)
}

export function openDatabase(path = resolve('data/workbench.db'), { seedDemo = true } = {}) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;')
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec(schema)
    const initialized = db.prepare('PRAGMA user_version').get()?.user_version
    if (!initialized) {
      const empty = ['games', 'platforms', 'sync_logs'].every(table => !db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get())
      if (empty && seedDemo) seed(db)
      db.exec('PRAGMA user_version = 1')
    }
    if (Number(initialized) < 2) {
      // CREATE TABLE IF NOT EXISTS leaves the original Phase 2 tables intact.
      for (const [table, columns] of Object.entries({
        daily_metrics: ['currency'],
        sync_logs: ['game_id', 'mode', 'platform_results_json'],
      })) {
        const existing = db.prepare(`PRAGMA table_info(${table})`).all()
        for (const column of columns) {
          if (!existing.some(row => row.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`)
        }
      }
      db.exec('PRAGMA user_version = 2')
    }
    if (Number(initialized) < 3) {
      const videoColumns = new Set(db.prepare('PRAGMA table_info(bilibili_videos)').all().map(row => row.name))
      for (const [column, definition] of Object.entries({
        is_public: 'INTEGER NOT NULL DEFAULT 1',
        first_published_at: 'TEXT',
        visibility_checked_at: 'TEXT',
      })) {
        if (!videoColumns.has(column)) db.exec(`ALTER TABLE bilibili_videos ADD COLUMN ${column} ${definition}`)
      }
      db.exec('PRAGMA user_version = 3')
    }
    db.exec('COMMIT')
    return db
  } catch (error) {
    db.exec('ROLLBACK')
    db.close()
    throw error
  }
}

const platforms = [
  { id: 'taptap', name: 'TapTap', region: 'CN', currency: 'CNY', rules: [
    ['rating', '平台评分', '分', 8, 7.5],
    ['click_rate', '点击转化率', '%', 10, 8],
    ['dau', '日活跃', '人', 1000, 800],
  ] },
  { id: 'wechat', name: '微信小游戏', region: 'CN', currency: 'CNY', rules: [
    ['d1_retention', '次日留存', '%', 35, 30],
    ['avg_playtime_sec', '人均游戏时长', '秒', 900, 720],
    ['share_rate', '分享率', '%', 5, 4],
  ] },
  { id: 'xiaohongshu', name: '小红书', region: 'CN', currency: 'CNY', rules: [
    ['d1_retention', '次日留存', '%', 30, 25],
    ['share_rate', '分享率', '%', 4, 3],
  ] },
  { id: 'steam', name: 'Steam', region: 'GLOBAL', currency: 'USD', rules: [
    ['positive_review_rate', '好评率', '%', 80, 75],
    ['dau', '日活跃', '人', 500, 400],
  ] },
] as const

const games = [
  { id: 'fog-diner', name: '雾岛食堂', status: 'operating', version: 'v1.2.0', next: 'v1.3.0', earlier: 'v1.1.0', description: '在海岛收集食材、解锁菜谱并经营一家食堂。', theme: '港口夜市', fix: '优化菜谱解锁引导', bindings: [[0, 'live'], [1, 'reviewing'], [2, 'pending']] },
  { id: 'paper-expedition', name: '纸上远征', status: 'developing', version: 'v0.7.0', next: 'v0.8.0', earlier: null, description: '纸片风格的回合制战术游戏，围绕地形和兵种搭配推进战役。', theme: '边境战役', fix: '调整首战关卡难度', bindings: [[0, 'pending'], [3, 'reviewing']] },
  { id: 'star-courier', name: '星轨快递', status: 'operating', version: 'v1.4.0', next: 'v1.5.0', earlier: 'v1.3.0', description: '驾驶货船穿越星系，在有限燃料下规划送货路线。', theme: '星际货运委托', fix: '增加货舱筛选条件', bindings: [[0, 'live'], [1, 'live'], [2, 'rejected'], [3, 'live']] },
  { id: 'mountain-shop', name: '山海杂货铺', status: 'maintenance', version: 'v1.0.3', next: 'v1.0.4', earlier: 'v1.0.2', description: '给山海经里的客人配货、收集商品并扩展杂货铺。', theme: '冬季维护', fix: '修复商品数量显示', bindings: [[0, 'live'], [2, 'live']] },
] as const

function seed(db: DatabaseSync) {
  const insertPlatform = db.prepare('INSERT INTO platforms (id,name,region,currency) VALUES (?,?,?,?)')
  const insertRule = db.prepare('INSERT INTO platform_kpi_rules (id,platform_id,metric_key,metric_label,unit,target_value,warning_value,description) VALUES (?,?,?,?,?,?,?,?)')
  for (const { id, name, region, currency, rules } of platforms) {
    insertPlatform.run(id, name, region, currency)
    for (const [key, label, unit, target, warning] of rules) {
      insertRule.run(`${id}-${key}`, id, key, label, unit, target, warning, '示例运营目标')
    }
  }

  const insertGame = db.prepare('INSERT INTO games (id,name,slug,status,current_version,description) VALUES (?,?,?,?,?,?)')
  const insertVersion = db.prepare('INSERT INTO game_versions (id,game_id,version_code,title,status,changelog,planned_date,released_date) VALUES (?,?,?,?,?,?,?,?)')
  const insertBinding = db.prepare('INSERT INTO game_platforms (id,game_id,platform_id,platform_app_id,live_version,review_status) VALUES (?,?,?,?,?,?)')
  const insertTask = db.prepare('INSERT INTO tasks (id,game_id,version_id,platform_id,title,priority,status,due_date,completed_at) VALUES (?,?,?,?,?,?,?,?,?)')
  const insertMetric = db.prepare(`
    INSERT INTO daily_metrics (game_id,platform_id,stat_date,is_final,impressions,dau,estimated_dau,d1_retention,
      revenue,revenue_cny,rating,avg_playtime_sec,extra_metrics_json,source)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'demo_sync')
  `)

  for (const [index, game] of games.entries()) {
    const currentId = game.id + '-current'
    const nextId = game.id + '-next'
    const released = game.status !== 'developing'
    insertGame.run(game.id, game.name, game.id, game.status, game.version, game.description)
    insertVersion.run(currentId, game.id, game.version, released ? '体验与稳定性更新' : '封闭测试版本',
      released ? 'released' : 'developing', '- ' + game.fix, calendarDate(released ? -4 : 3), released ? calendarDate(-4) : null)
    insertVersion.run(nextId, game.id, game.next, game.theme, index === 0 ? 'developing' : 'planned',
      '### 本次计划\n- 整理反馈并完成验收\n- 更新商店素材与版本说明', calendarDate(7 + index * 2), null)
    if (game.earlier) {
      insertVersion.run(game.id + '-earlier', game.id, game.earlier, '上期维护更新', 'released',
        '- 修复部分设备上的加载卡顿', calendarDate(-20), calendarDate(-20))
    }

    for (const [platformIndex, status] of game.bindings) {
      const platform = platforms[platformIndex]
      const version = status === 'live' ? game.version : released && status !== 'rejected' ? game.earlier : null
      insertBinding.run(game.id + '-' + platform.id, game.id, platform.id, 'demo-' + game.id, version, status)
      for (let day = -30; day <= 0; day++) {
        const base = released ? 1800 - index * 290 - platformIndex * 210 : 85 + platformIndex * 12
        const releaseLift = released && day >= -4 ? 1.19 : game.earlier && day >= -20 ? 1.07 : 1
        const spike = index === 0 && platformIndex === 0 && day === -1 ? 1.37 : 1
        const dau = Math.round((base + ((day + 31) * 73 + index * 11) % 150) * releaseLift * spike * (day === 0 ? 0.64 : 1))
        const revenue = released ? Math.round(dau * (platform.currency === 'USD' ? 0.027 : 0.16) * 100) / 100 : 0
        insertMetric.run(game.id, platform.id, calendarDate(day), day === 0 ? 0 : 1,
          dau * (8 + platformIndex), dau, day === 0 ? Math.round(dau * 1.56) : null,
          day === 0 ? null : 29.5 + index * 1.4 + platformIndex * 1.1, revenue,
          platform.currency === 'USD' ? Math.round(revenue * 720) / 100 : revenue,
          released ? 8.2 + platformIndex * 0.2 : null, 640 + 35 * platformIndex + 30 * index,
          JSON.stringify({ share_rate: 4.5 + platformIndex * 0.3, click_rate: 9.8 + index * 0.4, positive_review_rate: 87 }))
      }
    }
    const [first, second] = game.bindings
    insertTask.run(game.id + '-review', game.id, nextId, platforms[first[0]].id, '核对' + game.theme + '的验收清单', 'high', 'todo', calendarDate(index < 2 ? 0 : 2), null)
    insertTask.run(game.id + '-store', game.id, currentId, platforms[second[0]].id, '检查商店截图与版本说明', 'medium', 'doing', calendarDate(index % 2), null)
    insertTask.run(game.id + '-triage', game.id, currentId, null, '整理测试反馈与复现条件', 'low', 'done', calendarDate(-1), calendarDate(-1) + ' 10:30:00')
    if (index % 2 === 0) {
      insertTask.run(game.id + '-regression', game.id, nextId, null, '回归测试首次启动流程', 'medium', 'todo', calendarDate(3), null)
    }
  }
}
