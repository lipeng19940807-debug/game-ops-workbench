const beijingDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' })

export function shiftDay(date: string, days: number): string {
  const value = new Date(date + 'T00:00:00Z')
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

export function beijingWeekStart(now = new Date()): string {
  const date = beijingDate.format(now)
  const weekday = new Date(date + 'T00:00:00Z').getUTCDay()
  return shiftDay(date, -((weekday + 6) % 7))
}
