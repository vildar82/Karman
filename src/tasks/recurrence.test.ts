import { expect, it } from 'vitest';
import { nextOccurrence, validRepeat, type Repeat } from '../../trial/backend/lib/recurrence';

const daily: Repeat = { unit: 'day', interval: 1, zone: 'America/New_York' };
const weekly: Repeat = { unit: 'week', interval: 2, weekdays: [5, 1], zone: 'Asia/Kathmandu' };

it.each([
  ['2030-03-09T14:00Z', '2030-03-10T13:00Z'], // Preserve 09:00 across the spring change.
  ['2030-03-09T07:30Z', '2030-03-11T06:30Z'], // Skip the missing 02:30.
  ['2024-11-02T05:30Z', '2024-11-03T05:30Z'], // First 01:30.
  ['2024-11-03T05:30Z', '2024-11-04T06:30Z'],
])('keeps a local calendar across transitions after %s', (from, to) => {
  expect(nextOccurrence(Date.parse(from), daily, Date.parse(from))?.dueAt).toBe(Date.parse(to));
});

it('uses Monday-based weeks, skipping missed slots and the intervening week', () => {
  const monday = Date.parse('2026-01-04T19:00Z'); // 00:45 on Monday at UTC+05:45.
  const friday = Date.parse('2026-01-08T19:00Z');
  expect(nextOccurrence(monday, weekly, monday)?.dueAt).toBe(friday);
  expect(nextOccurrence(monday, weekly, friday)?.dueAt).toBe(Date.parse('2026-01-18T19:00Z'));
  expect(nextOccurrence(monday, weekly, Date.parse('2026-12-28T19:00Z'))?.dueAt)
    .toBe(Date.parse('2027-01-03T19:00Z'));
});

it('jumps from an old leap day to the first future anniversary with the original day', () => {
  const rule: Repeat = { unit: 'month', interval: 12, zone: 'Pacific/Kiritimati' };
  const first = nextOccurrence(Date.parse('2000-02-28T11:30Z'), rule, Date.parse('2031-01-01T10:00Z'))!;
  expect(first.dueAt).toBe(Date.parse('2031-02-27T11:30Z'));
  expect(nextOccurrence(first.dueAt, first.repeat, first.dueAt)?.dueAt).toBe(Date.parse('2032-02-28T11:30Z'));
});

it('applies a one-off deadline once and advances even after a long absence', () => {
  const nextAt = Date.parse('2000-01-02T23:00Z');
  const now = Date.parse('2032-01-01T23:00Z');
  const overridden = { ...daily, nextAt };
  const start = nextAt - 86400000;
  expect(nextOccurrence(start, overridden, start)).toEqual({ dueAt: nextAt, repeat: daily });
  expect(nextOccurrence(start, overridden, now)).toEqual({ dueAt: now + 86400000, repeat: daily });
});

it('rejects invalid schedules and unknown fields', () => {
  for (const patch of [{ interval: 0 }, { interval: 1.1 }, { interval: 366 }, { zone: 'Nowhere' },
    { weekdays: [] }, { weekdays: [2, 2] }, { weekdays: [8] }, { monthDay: 32 }, { nextAt: 13 }, { owner: 2 }]) {
    expect(validRepeat({ ...weekly, ...patch })).toBe(false);
  }
});