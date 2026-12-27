export type Repeat = {
  unit: 'day' | 'week' | 'month';
  interval: number;
  zone: string;
  weekdays?: number[]; // ISO, Monday = 1
  monthDay?: number; // Original day, retained across short months.
  nextAt?: number; // One explicit start for the next occurrence.
};

const day = 86400000;
const fields = ['unit', 'interval', 'zone', 'weekdays', 'monthDay', 'nextAt'];

export function minute(value: number) {
  return Number.isSafeInteger(value) && value > 0 && value < 253402300800000 && value % 60000 === 0;
}

function calendar(timeZone: string) {
  const format = new Intl.DateTimeFormat('en-GB', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
  });
  // Represent wall-clock fields on a UTC axis so calendar arithmetic ignores changes in offset.
  function wall(time: number) {
    const p = Object.fromEntries(format.formatToParts(time).map(part => [part.type, Number(part.value)]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  }
  function instant(local: number) {
    // Try the offsets on either side of a transition. Choose the first fold and skip nonexistent minutes.
    for (const sample of [local - day, local + day]) {
      const utc = local + sample - wall(sample);
      if (wall(utc) === local && minute(utc)) return utc;
    }
  }
  return { wall, instant };
}

export function validRepeat(rule: Repeat) {
  if (!rule || typeof rule !== 'object' || Object.keys(rule).some(k => !fields.includes(k))) return false;
  const { unit, interval, zone, weekdays, monthDay, nextAt } = rule;
  if (!['day', 'week', 'month'].includes(unit) || !Number.isInteger(interval) || interval < 1 || interval > 365 ||
      typeof zone !== 'string' || !zone || zone.length > 80 || (nextAt !== undefined && !minute(nextAt))) return false;
  if (weekdays !== undefined && (unit !== 'week' || !Array.isArray(weekdays) || !weekdays.length ||
      weekdays.length > 7 || new Set(weekdays).size !== weekdays.length ||
      !weekdays.every(d => Number.isInteger(d) && d >= 1 && d <= 7))) return false;
  if (monthDay !== undefined && (unit !== 'month' || !Number.isInteger(monthDay) ||
      monthDay < 1 || monthDay > 31)) return false;
  try { calendar(zone); return true; } catch { return false; }
}

export function nextOccurrence(dueAt: number, rule: Repeat, now: number) {
  const { nextAt, monthDay, ...repeat } = rule;
  if (nextAt && nextAt > now) return { dueAt: nextAt, repeat };
  const start = nextAt ?? dueAt;
  const { wall, instant } = calendar(rule.zone);
  const anchor = wall(start);
  const after = Math.max(start, now);
  const local = wall(after);
  const date = new Date(anchor);
  const { interval, unit } = repeat;
  if (unit === 'month') {
    const target = new Date(local);
    const months = (target.getUTCFullYear() - date.getUTCFullYear()) * 12 + target.getUTCMonth() - date.getUTCMonth();
    const wanted = (!nextAt && monthDay) || date.getUTCDate();
    const cycle = Math.max(1, Math.floor(months / interval));
    for (let i = cycle; i < cycle + 4; i++) {
      const month = date.getUTCMonth() + i * interval;
      const last = new Date(Date.UTC(date.getUTCFullYear(), month + 1, 0)).getUTCDate();
      const time = instant(Date.UTC(date.getUTCFullYear(), month, Math.min(wanted, last)) + anchor % day);
      if (time && time > after) return { dueAt: time, repeat: { ...repeat, monthDay: wanted } };
    }
    return;
  }

  const weekday = date.getUTCDay() || 7;
  const base = unit === 'week' ? anchor - (weekday - 1) * day : anchor;
  const period = interval * (unit === 'week' ? 7 : 1) * day;
  const days = unit === 'week' ? [...(repeat.weekdays ?? [weekday])].sort((a, b) => a - b) : [1];
  const cycle = Math.max(0, Math.floor((local - base) / period));
  for (let i = cycle; i < cycle + 4; i++) {
    for (const d of days) {
      const candidate = base + period * i + (d - 1) * day;
      if (candidate <= anchor) continue;
      const time = instant(candidate);
      if (time && time > after) return { dueAt: time, repeat };
    }
  }
}