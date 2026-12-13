interface CsvRow {
  line: number
  cells: string[]
  error?: string
}

export const csvNumberFields = ['impressions', 'dau', 'estimated_dau', 'd1_retention', 'revenue',
  'revenue_cny', 'rating', 'avg_playtime_sec'] as const
const headers = new Set([
  'game_id', 'game_slug', 'platform_id', 'stat_date', 'is_final', 'currency', 'extra_metrics', ...csvNumberFields,
])

function readRows(text: string) {
  const rows: CsvRow[] = []
  let line = 1
  let start = line
  let cells: string[] = []
  let field = ''
  let quoted = false
  let closed = false
  let error: string | undefined

  function finishField() {
    cells.push(field)
    field = ''
    closed = false
  }
  function finishRow() {
    finishField()
    if (error || cells.some(cell => cell.trim())) rows.push({ line: start, cells, error })
    cells = []
    error = undefined
    start = line
  }

  text = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === '\n') line++
    if (quoted && char === '"' && text[i + 1] === '"') {
      field += '"'
      i++
    } else if (quoted && char === '"') {
      quoted = false
      closed = true
    } else if (quoted) {
      field += char
    } else if (char === ',') {
      finishField()
    } else if (char === '\n') {
      finishRow()
    } else if (char === '"' && !field && !closed) {
      quoted = true
    } else if (char === '"' || (closed && !/\s/.test(char))) {
      error = 'CSV 引号格式无效'
    } else if (!closed) {
      field += char
    }
  }
  if (quoted) error = 'CSV 引号未闭合'
  finishRow()
  return rows
}

export function parseCsv(text: string) {
  const [header, ...rows] = readRows(text)
  const keys = header?.cells.map(cell => cell.trim().toLowerCase()) ?? []
  if (header?.error || keys.some(key => !headers.has(key)) || new Set(keys).size !== keys.length ||
    !keys.includes('platform_id') || !keys.includes('stat_date') || !(keys.includes('game_id') || keys.includes('game_slug'))) {
    throw new Error('表头须包含 game_slug 或 game_id、platform_id、stat_date，且列名有效并唯一')
  }
  if (!rows.length) throw new Error('CSV 至少需要一行数据')
  if (rows.length > 500) throw new Error('每次最多导入 500 行')
  return rows.map(({ line, cells, error }) => {
    if (error || cells.length !== keys.length) return { line, error: error ?? '列数与表头不一致' }
    const data: Record<string, unknown> = {}
    for (const [i, key] of keys.entries()) {
      const value = cells[i].trim()
      if (!value) continue
      if (key === 'is_final') {
        const lower = value.toLowerCase()
        data[key] = ['true', '1'].includes(lower) ? true : ['false', '0'].includes(lower) ? false : value
      } else if (key === 'extra_metrics') {
        try { data[key] = JSON.parse(value) }
        catch { return { line, error: 'extra_metrics 必须是 JSON 对象' } }
      } else {
        data[key] = csvNumberFields.some(field => field === key) ? Number(value) : value
      }
    }
    return { line, data }
  })
}
