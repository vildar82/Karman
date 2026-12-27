import { milestones, sections } from '../../trial/backend/lib/taskModel';
import type { Card, Fields, Section } from '../../trial/backend/lib/taskModel';
import type { Language } from '../i18n';
import { Markdown } from './Markdown';
import { Deadline, RepeatSettings, ScheduleEditor } from './Deadline';
import { taskLabels } from './labels';

export function fieldsOf(card: Card): Fields {
  const { title, project, status, description, proof, milestones, dueAt, reminder, repeat } = card;
  return { title, project, status, description, proof, milestones, dueAt, reminder, repeat };
}

export function TaskForm({ editing, language, card, fields, update, origin, fragment, submit, now, telegram, shared }: {
  shared?: boolean;
  now: number;
  telegram: boolean;
  editing: boolean;
  language: Language;
  card?: Card;
  fields: Fields;
  update: (fields: Fields) => void;
  origin?: string;
  fragment?: boolean;
  submit: () => void;
}) {
  const t = taskLabels[language];
  const date = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' });
  const state = fields.reminder?.at === card?.reminder?.at ? card?.delivery : undefined;
  const reminder = fields.reminder && <p className="notice">
    {fields.status === 'archive' ? t.paused : card && fields.reminder.at <= card.created ? t.missed : <>
      {t.remind} · {date.format(fields.reminder.at)}
      {state && ' · ' + ({ retry: t.retrying, sent: t.sent, failed: t.rejected, unknown: t.unknown })[state]}
    </>}
  </p>;
  return <>
    {!card && <p className="origin">{origin && <span>{t.attachedTo} · <strong>{origin}</strong>
      {fragment && ' · ' + t.chosen}</span>}{t.willCreate}</p>}
    {!editing ? <article className="task-reading">
      <h1>{fields.title.trim() || t.blank}</h1>
      <Deadline task={fields} language={language} now={now} />
      <RepeatSettings fields={fields} language={language} now={now} />
      {reminder}
      {fields.description.trim() ? <Markdown source={fields.description} />
        : <p className="notice">{t.noDescription}</p>}
      {fields.proof && <section><h3>{t.proof}</h3><Markdown source={fields.proof} /></section>}
      {card && <section>
        <h3>{t.stages}</h3>
        <ul className="task-stages">{milestones.map(value =>
          <li key={value} data-done={fields.milestones.includes(value)}>
            {fields.milestones.includes(value) ? '✓' : '○'} {t[value]}
          </li>)}</ul>
      </section>}
    </article> : <form id="task-form" onSubmit={e => { e.preventDefault(); submit(); }}>
      <label>{t.title}
        <input className="task-input" autoFocus={!card} value={fields.title} maxLength={200} required
          onChange={e => update({ ...fields, title: e.target.value })} />
      </label>
      <div className="task-properties">
        <label>{t.project}
          <input className="task-input" value={fields.project} maxLength={100}
            onChange={e => update({ ...fields, project: e.target.value })} />
        </label>
        {card && !shared && <label>{t.status}
          <select className="task-input" value={fields.status} onChange={e => {
            const status = e.target.value as Section;
            if (status === 'archive' && !fields.repeat && fields.reminder?.at !== card.reminder?.at) {
              update({ ...fields, status, reminder: null });
            } else update({ ...fields, status });
          }}>
            {sections.map(section => <option value={section} key={section}>{t[section]}</option>)}
          </select>
        </label>}
      </div>
      {card && (shared || fields.status === 'archive' || fields.proof) && <label>{t.proof}
        <textarea className="task-input" required={fields.status === 'archive'} value={fields.proof} rows={2}
          maxLength={2000} onChange={e => update({ ...fields, proof: e.target.value })} />
      </label>}
      {!shared && <ScheduleEditor fields={fields} update={update} language={language} telegram={telegram} />}
      {!shared && !card?.nextId && card?.status !== 'archive' &&
        <RepeatSettings fields={fields} update={update} language={language} now={now} />}
      {reminder}
      <label>{t.description}
        <textarea className="task-input" rows={12} maxLength={16000} value={fields.description}
          onChange={e => update({ ...fields, description: e.target.value })} />
      </label>
      {card && <>
        <details className="milestones" open={fields.milestones.length > 0 || undefined}>
          <summary>{t.stages}</summary>
          <div>{milestones.map(value => <label key={value}>
            <input type="checkbox" checked={fields.milestones.includes(value)}
              onChange={e => update({ ...fields, milestones: e.target.checked
                ? [...fields.milestones, value] : fields.milestones.filter(m => m !== value) })} />
            {t[value]}
          </label>)}</div>
        </details>
      </>}
    </form>}
    {card && <div className="task-meta">
      {card.history.length > 0 && <details className="task-history">
        <summary>{t.history} · {card.history.length}</summary>
        {card.history.map(item => <p key={item.at}><time>{date.format(item.at)}</time> · {item.proof}</p>)}
      </details>}
      <small>{t.updated} · {date.format(card.updated)}</small>
    </div>}
  </>;
}