import type { Binding, Version } from '../../shared/model'

export const unassignedBoard = 'unassigned'
const evidence = new Map<string, { alias: string; marker: RegExp }>([
  ['taptap', { alias: 'TapTap', marker: /^TapTap(?=\s|[·：:]|$)/i }],
  ['xiaohongshu', { alias: '小红书小工具|小红书', marker: /^小红书(?=小工具|\s|[·：:]|$)/ }],
  ['bilibili-toy', { alias: 'B\\s*站\\s*Toy', marker: /^B\s*站\s*Toy(?=\s|[·：:]|$)/i }],
  ['bilibili-video', { alias: 'B\\s*站宣传视频', marker: /^B\s*站宣传视频(?=\s|[·：:]|$)/ }],
  ['233', { alias: '233(?:乐园)?', marker: /^(?:《[^》]+》\s*)?233(?:乐园)?(?=\s|[·：:\-]|$)/ }],
  ['douyin-interest-card', { alias: '抖音兴趣卡', marker: /^抖音兴趣卡(?=\s|[·：:]|$)/ }],
  ['wechat', { alias: '微信小游戏', marker: /^微信小游戏(?=\s|[·：:]|$)/ }],
  ['app-store', { alias: 'App Store(?:（iOS）)?|iOS', marker: /^App Store(?=\s|[（(·：:]|$)/i }],
  ['itch', { alias: 'itch\\.io', marker: /^itch\.io(?=\s|[·：:]|$)/i }],
  ['playgama-sandbox', { alias: 'Playgama(?: 沙盒)?', marker: /^Playgama(?=\s|[·：:]|$)/i }],
  ['kongregate', { alias: 'Kongregate', marker: /^Kongregate(?=\s|[·：:]|$)/i }],
])

// Older version rows don't carry a platform foreign key. Use explicit metadata,
// not generic version shapes, game IDs, or prose mentioning another channel.
export function versionBoardId(version: Version, bindings: Binding[]): string {
  const code = version.version_code.trim()
  const explicitTitles = [version.title?.trim() ?? '', ...(version.changelog ?? '').split(/\r?\n/)
    .flatMap(line => { const source = line.match(/^\s*来源[：:]\s*(.+)/); return source ? [source[1]] : [] })]
  const explicit = [...evidence].filter(([, { alias, marker }]) =>
    new RegExp('(?:^|\\s*·\\s*)(?:' + alias + ')$', 'i').test(code) || marker.test(code) ||
    explicitTitles.some(title => marker.test(title))).map(([id]) => id)
  if (explicit.length) return explicit.length === 1 ? explicit[0] : unassignedBoard
  const exact = bindings.filter(binding => binding.live_version?.trim() === code)
  return exact.length === 1 ? exact[0].platform_id : unassignedBoard
}

export function versionBoardGroups(rows: Version[], bindings: Binding[]) {
  const groups = new Map<string, Version[]>()
  for (const row of rows) {
    const key = versionBoardId(row, bindings)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(row)
  }
  return groups
}

export function liveVersionRecord(rows: Version[], binding?: Binding) {
  const live = binding?.live_version?.trim()
  if (!live) return undefined
  const exact = rows.find(row => row.version_code.trim() === live)
  if (exact) return exact
  if (binding?.platform_id === '233' && /^\d+\.\d+\.\d+$/.test(live)) {
    return rows.find(row => row.version_code === '233-' + live && row.status === 'released')
  }
}
