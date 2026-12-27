import { projectKey, projectStyle, TaskTags } from './TaskTags';
import { useState } from 'react';
import { sections } from '../../trial/backend/lib/taskModel';
import type { Section, Summary } from '../../trial/backend/lib/taskModel';
import type { TaskLabels } from './labels';
import type { Language } from '../i18n';
import { Deadline } from './Deadline';

export function useTaskFilters() {
  const [filter, setFilter] = useState<Section | 'all'>('all');
  const [query, setQuery] = useState('');
  const [project, setProject] = useState<string | null>(null);
  function clear() {
    setFilter('all');
    setQuery('');
    setProject(null);
  }
  return { filter, setFilter, query, setQuery, project, setProject, clear };
}

export function TaskList({ filters, tasks, text, choose, empty, picker = false, language, now }: {
  language: Language;
  now: number;
  filters: ReturnType<typeof useTaskFilters>;
  tasks: Summary[];
  text: TaskLabels;
  choose: (task: Summary) => void;
  empty: string;
  picker?: boolean;
}) {
  const { filter, setFilter, query, setQuery, project, setProject } = filters;
  const projects = new Map(tasks.map(task => [projectKey(task.project), task.project.trim()]));
  const selected = project === null ? null : projectKey(project);
  if (selected !== null && !projects.has(selected)) projects.set(selected, project!);
  const term = projectKey(query);
  const matched = tasks.filter(task => (selected === null || projectKey(task.project) === selected) &&
    [task.title, task.project, '#' + task.number].some(field => projectKey(field).includes(term)));
  const groups = sections.map(section => ({ section, items: matched.filter(t => t.status === section) }));
  const visible = groups.filter(group => (filter === 'all' || filter === group.section) && group.items.length);
  if (!tasks.length && !query && project === null && filter === 'all') return <p className="tasks-empty">{empty}</p>;

  return <>
    <input type="search" className="task-input" placeholder={text.search} aria-label={text.search}
      value={query} onChange={e => setQuery(e.target.value)} />
    <div className="task-filters" role="group" aria-label={text.status}>
      {(['all', ...sections] as const).map(section => <button className="task-tag" key={section}
        data-section={section} aria-pressed={section === filter} onClick={() => setFilter(section)}>
        {text[section]}
      </button>)}
    </div>
    <div className="task-filters projects" role="group" aria-label={text.project}>
      <button className="task-tag project" aria-pressed={selected === null} onClick={() => setProject(null)}>
        {text.all}
      </button>
      {[...projects.keys()].sort((a, b) => a.localeCompare(b)).map(key =>
        <button key={key} className="task-tag project" style={projectStyle(key)}
          aria-pressed={selected === key} onClick={() => setProject(projects.get(key)!)}>
          {projects.get(key) || text.noProject}
        </button>)}
    </div>
    {!visible.length && <p className="tasks-empty">{text.noMatches}</p>}
    {visible.map(({ section, items }) => <section key={section} className="task-group">
      <h3 data-section={section}><span className="status-dot" />{text[section]} <small>{items.length}</small></h3>
      {items.map(task => <button key={task.id} className="task-row" onClick={() => choose(task)}>
        <span className="task-number">#{task.number}</span>
        <span className="task-row-body">
          <strong>{task.title}</strong>
          <Deadline task={task} language={language} now={now} />
          <span className="task-tags">
            <TaskTags task={task} text={text} />
            {!!task.links.length && <small>{text.noteCount} {task.links.length}</small>}
          </span>
        </span>
        <span aria-hidden="true">{picker ? '+' : '›'}</span>
      </button>)}
    </section>)}
  </>;
}