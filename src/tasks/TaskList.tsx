import { useState } from 'react';
import { sections } from '../../trial/backend/lib/taskModel';
import type { Section, Summary } from '../../trial/backend/lib/taskModel';
import type { TaskLabels } from './labels';

export function TaskList({ tasks, text, choose, empty, picker = false }: {
  tasks: Summary[];
  text: TaskLabels;
  choose: (task: Summary) => void;
  empty: string;
  picker?: boolean;
}) {
  const [filter, setFilter] = useState<Section | 'all'>('all');
  const [query, setQuery] = useState('');
  const term = query.toLowerCase().trim();
  const matched = tasks.filter(task => [task.title, task.project, '#' + task.number]
    .some(field => field.toLowerCase().includes(term)));
  const groups = sections.map(section => ({ section, items: matched.filter(t => t.status === section) }));
  const visible = groups.filter(group => (filter === 'all' || filter === group.section) && group.items.length);
  if (!tasks.length) return <p className="tasks-empty">{empty}</p>;

  return <>
    <input type="search" className="task-input" placeholder={text.search} aria-label={text.search}
      value={query} onChange={e => setQuery(e.target.value)} />
    <div className="task-filters">
      {(['all', ...sections] as const).map(section => <button key={section} aria-pressed={section === filter}
        onClick={() => setFilter(section)}>{text[section]}</button>)}
    </div>
    {!visible.length && <p className="tasks-empty">{text.noMatches}</p>}
    {visible.map(({ section, items }) => <section key={section} className="task-group" data-section={section}>
      <h3><span className="status-dot" />{text[section]} <small>{items.length}</small></h3>
      {items.map(task => <button key={task.id} className="task-row" onClick={() => choose(task)}>
        <span className="task-number">#{task.number}</span>
        <span className="task-row-body">
          <strong>{task.title}</strong>
          <span>{[task.project, text[task.status],
            task.links.length ? text.noteCount + '\u00a0' + task.links.length : '']
            .filter(Boolean).join(' · ')}</span>
        </span>
        <span aria-hidden="true">{picker ? '+' : '›'}</span>
      </button>)}
    </section>)}
  </>;
}