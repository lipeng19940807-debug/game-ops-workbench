export type SortDirection = 'ascending' | 'descending'
export type TableSort = { key: string; direction: SortDirection }

const collator = new Intl.Collator('zh-CN', { numeric: true })

export function sortTableRows<T>(
  rows: readonly T[], sort: TableSort | null, getValue: (row: T, key: string) => number | string | null | undefined,
): T[] {
  if (!sort) return [...rows]

  const direction = sort.direction === 'ascending' ? 1 : -1
  return rows.map(row => {
    const value = getValue(row, sort.key)
    const missing = typeof value === 'number' ? !Number.isFinite(value) : !value?.trim()
    return { row, value: missing ? null : value }
  }).sort((left, right) => {
    if (left.value == null) return right.value == null ? 0 : 1
    if (right.value == null) return -1
    const comparison = typeof left.value === 'number' && typeof right.value === 'number'
      ? left.value - right.value
      : collator.compare(String(left.value), String(right.value))
    return direction * comparison
  }).map(({ row }) => row)
}
