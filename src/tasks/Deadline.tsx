import type { Fields } from '../../trial/backend/lib/taskModel';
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
  task: Pick<Fields, 'dueAt' | 'status'>; language: Language; now: number;
}) {
  if (!task.dueAt) return null;
  const t = taskLabels[language];
  const left = task.dueAt - now;
  const state = task.status === 'archive' ? 'due' : left <= 0 ? 'overdue' : left <= 86400000 ? 'soon' : 'due';
  const date = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' });
  return <time className="task-deadline" data-state={state} dateTime={new Date(task.dueAt).toISOString()}>
    {t[state]} · {date.format(task.dueAt)}
  </time>;
}

export function ScheduleEditor({ fields, update, language, telegram }: {
  fields: Fields; update: (fields: Fields) => void; language: Language; telegram: boolean;
}) {
  const t = taskLabels[language];
  const { dueAt, reminder } = fields;
  const lead = dueAt && reminder ? dueAt - reminder.at : null;
  const archived = fields.status === 'archive';
  return <div className="task-properties task-schedule">
    <label>{t.due} · {t.local}
      <input className="task-input" type="datetime-local" defaultValue={localTime(dueAt)} max="9999-12-31T23:59"
        onChange={event => {
          const value = fromLocal(event.target.value);
          const next = value && lead != null && !archived ? { at: value - lead, language } : null;
          update({ ...fields, dueAt: value, reminder: next });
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