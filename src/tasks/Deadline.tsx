import type { Fields } from '../../trial/backend/lib/taskModel';
import { nextOccurrence, validRepeat, type Repeat } from '../../trial/backend/lib/recurrence';
import type { Language } from '../i18n';
import { taskLabels } from './labels';

function localTime(time?: number | null) {
  if (!time || !Number.isFinite(time)) return '';
  const date = new Date(time);
  return new Date(time - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function fromLocal(value: string) {
  if (!value) return null;
  const time = new Date(value).getTime();
  // Date normalizes a missing spring hour. Do not silently save the next hour.
  return localTime(time) === value ? time : NaN;
}

export function Deadline({ task, language, now }: {
  task: Pick<Fields, 'dueAt' | 'status' | 'repeat'>; language: Language; now: number;
}) {
  if (!task.dueAt) return null;
  const t = taskLabels[language];
  const left = task.dueAt - now;
  const state = task.status === 'archive' ? 'due' : left <= 0 ? 'overdue' : left <= 86400000 ? 'soon' : 'due';
  const date = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' });
  return <time className="task-deadline" data-state={state} dateTime={new Date(task.dueAt).toISOString()}>
    {t[state]} · {date.format(task.dueAt)}{task.repeat && ' · ↻ ' + ruleText(task.repeat, language)}
  </time>;
}

export function ScheduleEditor({ fields, update, language, telegram }: {
  fields: Fields; update: (fields: Fields) => void; language: Language; telegram: boolean;
}) {
  const t = taskLabels[language];
  const { dueAt, reminder } = fields;
  const lead = dueAt && reminder ? dueAt - reminder.at : null;
  const archived = fields.status === 'archive' && !fields.repeat;
  return <div className="task-properties task-schedule">
    <label>{t.due} · {t.local}
      <input className="task-input" type="datetime-local" defaultValue={localTime(dueAt)} max="9999-12-31T23:59"
        onChange={event => {
          const value = fromLocal(event.target.value);
          const next = value && lead != null && !archived ? { at: value - lead, language } : null;
          const repeat = value && fields.repeat ? { ...fields.repeat, monthDay: undefined, nextAt: undefined } : null;
          update({ ...fields, dueAt: value, reminder: next, repeat });
        }} />
    </label>
    {telegram && <label>{t.remind}
      <select className="task-input" disabled={!dueAt || (archived && !reminder)} value={lead ?? ''}
        onChange={event => update({ ...fields, reminder: event.target.value === '' ? null :
          { at: dueAt! - Number(event.target.value), language } })}>
        <option value="">{t.off}</option>
        <option disabled={archived} value="0">{t.atDue}</option>
        <option disabled={archived} value="900000">{t.quarter}</option>
        <option disabled={archived} value="3600000">{t.hour}</option>
        <option disabled={archived} value="86400000">{t.day}</option>
      </select>
    </label>}
  </div>;
}

function dayLabel(day: number, language: Language) {
  const date = new Date(Date.UTC(2024, 0, day)); // January 1 was a Monday.
  return date.toLocaleDateString(language, { timeZone: 'UTC', weekday: 'short' });
}

function ruleText(rule: Repeat, language: Language) {
  const t = taskLabels[language];
  const frequency = rule.interval === 1 ? { day: t.daily, week: t.weekly, month: t.monthly }[rule.unit] :
    t.every + ' ' + new Intl.NumberFormat(language, {
      style: 'unit', unit: rule.unit, unitDisplay: 'long',
    }).format(rule.interval);
  return frequency + (rule.weekdays ? ' · ' + rule.weekdays.map(d => dayLabel(d, language)).join(', ') : '');
}

export function RepeatSettings({ fields, update, language, now }: {
  fields: Fields; update?: (value: Fields) => void; language: Language; now: number;
}) {
  const { repeat, dueAt } = fields;
  const t = taskLabels[language];
  if (!update && !repeat) return null;
  const next = dueAt && repeat && validRepeat(repeat) && nextOccurrence(dueAt, repeat, now);
  const days = repeat?.weekdays ?? [];
  const change = (rule: Repeat | null) => update?.({ ...fields, repeat: rule });
  return <div className="repeat-settings">
    {update && <div className="task-properties">
      <label>{t.repeat}
        <select className="task-input" disabled={!dueAt} value={repeat?.unit ?? ''} onChange={event => {
          const unit = event.target.value as Repeat['unit'];
          change(unit ? { unit, interval: 1, zone: repeat?.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone }
            : null);
        }}>
          <option value="">{t.noRepeat}</option>
          <option value="day">{t.daily}</option>
          <option value="week">{t.weekly}</option>
          <option value="month">{t.monthly}</option>
        </select>
      </label>
      {repeat && <label>{t.interval}
        <input className="task-input" type="number" inputMode="numeric" min="1" max="365" required
          value={repeat.interval || ''} onChange={e => change({ ...repeat, interval: Number(e.target.value) })} />
      </label>}
    </div>}
    {update && repeat?.unit === 'week' && <div className="repeat-days" role="group" aria-label={t.weekdays}>
      {[1, 2, 3, 4, 5, 6, 7].map(d => <button type="button" key={d} aria-pressed={days.includes(d)}
        onClick={() => {
          const selected = days.includes(d) ? days.filter(v => v !== d) : [...days, d].sort();
          change({ ...repeat, weekdays: selected.length ? selected : undefined });
        }}>{dayLabel(d, language)}</button>)}
    </div>}
    {repeat && <>
      {!!next && <p className="notice">
        {update && ruleText(repeat, language) + ' · '}{repeat.zone}
        {(!update || !repeat.nextAt || repeat.nextAt !== next.dueAt) && <><br />
        <strong>{t.nextDue} · {new Intl.DateTimeFormat(language, {
          dateStyle: 'medium', timeStyle: 'short',
        }).format(next.dueAt)}</strong> · {t.local}</>}
      </p>}
      {update && (repeat.nextAt === undefined ?
        <button type="button" disabled={!next} onClick={() => next && change({ ...repeat, nextAt: next.dueAt })}>
          {t.override}
        </button> : <>
          <label>{t.nextDue} · {t.local}
            <input className="task-input" type="datetime-local" max="9999-12-31T23:59"
              defaultValue={localTime(repeat.nextAt)} required
              onChange={e => change({ ...repeat, nextAt: fromLocal(e.target.value) ?? NaN })} />
          </label>
          <button type="button" onClick={() => change({ ...repeat, nextAt: undefined })}>{t.resetNext}</button>
        </>)}
      <p className="notice">{t.seriesHelp}</p>
    </>}
  </div>;
}