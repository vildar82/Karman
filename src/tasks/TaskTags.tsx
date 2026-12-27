import type { CSSProperties } from 'react';
import type { Fields } from '../../trial/backend/lib/taskModel';
import type { TaskLabels } from './labels';

export function projectKey(name: string) {
  return name.normalize().trim().replace(/\s+/g, ' ').toLowerCase();
}

export function projectStyle(name: string) {
  const key = projectKey(name);
  if (!key) return;
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) {
    hash = Math.imul(hash ^ key.charCodeAt(i), 16777619);
  }
  return { '--tone': 'hsl(' + ((hash >>> 0) % 360) + ' 67% 46%)' } as CSSProperties;
}

export function ProjectTag({ project, text }: { project: string; text: TaskLabels }) {
  return <span className="task-tag project" style={projectStyle(project)}>
    <span>{project.trim() || text.noProject}</span>
  </span>;
}

export function TaskTags({ task, text }: { task: Pick<Fields, 'project' | 'status'>; text: TaskLabels }) {
  return <>
    <ProjectTag project={task.project} text={text} />
    <span className="task-tag" data-section={task.status}>{text[task.status]}</span>
  </>;
}