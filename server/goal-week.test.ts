import assert from 'node:assert/strict'
import { test } from 'node:test'
import { beijingWeekStart, shiftDay } from '../shared/goal-week.js'

test('goal weeks switch on Monday in Beijing, not at UTC midnight', () => {
  assert.equal(beijingWeekStart(new Date('2026-12-06T15:59:59Z')), '2026-11-30')
  assert.equal(beijingWeekStart(new Date('2026-12-06T16:00:00Z')), '2026-12-07')
  assert.equal(shiftDay('2026-12-28', 6), '2027-01-03')
})
