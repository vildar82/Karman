import { useLayoutEffect, useRef, useState } from 'react';
import { sections, type Section, type Summary } from '../../trial/backend/lib/taskModel';
import type { Language } from '../i18n';
import { Deadline } from './Deadline';
import { ProjectTag } from './TaskTags';
import type { TaskLabels } from './labels';
import './board.css';

export type BoardPosition = {
  left: number;
  tops: Partial<Record<Section, number>>;
  focus?: number;
  expanded?: boolean;
};

export type BoardOptions = {
  doing: number;
  move: (task: Summary, status: Section) => void;
  position: React.RefObject<BoardPosition>;
};

type Props = BoardOptions & {
  groups: { section: Section; items: Summary[] }[];
  text: TaskLabels;
  language: Language;
  now: number;
  choose: (task: Summary) => void;
  search: React.ReactNode;
  filters: React.ReactNode;
  actions: React.ReactNode;
  filterCount: number;
};

export function TaskBoard({
  groups, text, language, now, choose, move, doing, search, actions, filters, filterCount, position,
}: Props) {
  const board = useRef<HTMLDivElement>(null);
  const drag = useRef<Summary | null>(null);
  const [over, setOver] = useState<Section>();
  const [expanded, setExpanded] = useState(() => position.current.expanded ?? false);
  const draggable = window.matchMedia('(any-pointer: fine)').matches;

  useLayoutEffect(() => {
    const el = board.current!;
    const saved = position.current;
    el.scrollLeft = saved.left;
    for (const lane of el.querySelectorAll<HTMLElement>('.board-lane')) {
      lane.scrollTop = saved.tops[lane.dataset.lane as Section] ?? 0;
    }
  }, [position]);

  function step(direction: number) {
    const [first, second] = board.current!.children;
    if (first && second) {
      const width = second.getBoundingClientRect().left - first.getBoundingClientRect().left;
      board.current!.scrollBy({ left: direction * width });
    }
  }
  function finishDrag() {
    drag.current = null;
    setOver(undefined);
  }

  return <>
    <div className="board-tools">
      {search}
      <button className="board-filter" aria-expanded={expanded} onClick={() => {
        position.current.expanded = !expanded;
        setExpanded(!expanded);
      }}>
        <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor"
          strokeWidth="1.6" aria-hidden="true">
          <path d="M1 5h4m4 0h8M1 13h8m4 0h4" /><circle cx="7" cy="5" r="2" /><circle cx="11" cy="13" r="2" />
        </svg>
        {text.filters}{filterCount > 0 && ' · ' + filterCount}
      </button>
      <span className="board-limit" data-section="doing" data-full={doing >= 2}
        title={doing >= 2 ? text.limit : undefined}>
        <span className="status-dot" />{text.doing} · {doing}/2
      </span>
      {actions}
      {groups.length > 1 && <div className="board-pages">
        <button aria-label={text.previousColumn} onClick={() => step(-1)}>‹</button>
        <button aria-label={text.nextColumn} onClick={() => step(1)}>›</button>
      </div>}
    </div>
    {expanded && <div className="board-filters">{filters}</div>}
    <div className="task-board" ref={board} onScroll={e => { position.current.left = e.currentTarget.scrollLeft; }}>
      {groups.map(({ section, items }) => <section key={section} aria-label={text[section]}
        className="board-column" data-section={section} data-over={over === section}
        onDragOver={e => {
          if (!drag.current || drag.current.status === section) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          setOver(section);
        }}
        onDragLeave={e => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(undefined);
        }}
        onDrop={e => {
          if (!drag.current) return;
          e.preventDefault();
          move(drag.current, section);
          finishDrag();
        }}>
        <h3><span className="status-dot" />{text[section]}<span>{items.length}</span></h3>
        <div className="board-lane" data-lane={section}
          onScroll={e => { position.current.tops[section] = e.currentTarget.scrollTop; }}>
          {!items.length && <p>{text.emptyColumn}</p>}
          {items.map(task => <div key={task.id} className="board-card" draggable={draggable}
            onDragStart={e => {
              if (e.currentTarget.closest('fieldset:disabled')) { e.preventDefault(); return; }
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('application/x-karman-task', 'move');
              drag.current = task;
            }} onDragEnd={finishDrag}>
            <button className="board-open" data-number={task.number} onClick={() => choose(task)}>
              <span className="board-meta">
                <span className="task-number">#{task.number}</span>
                <ProjectTag project={task.project} text={text} />
              </span>
              <strong>{task.title}</strong>
              <Deadline task={task} language={language} now={now} />
              {!!task.links.length && <small>{text.noteCount} {task.links.length}</small>}
            </button>
            <label className="board-move" title={text.move}>
              <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor"
                strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 6h14m-3-3 3 3-3 3M17 14H3m3-3-3 3 3 3" />
              </svg>
              <select aria-label={text.move + ' · #' + task.number} value={task.status}
                onChange={e => move(task, e.target.value as Section)}>
                {sections.map(s => <option key={s} value={s}
                  disabled={s === 'doing' && doing >= 2 && task.status !== 'doing'}>{text[s]}</option>)}
              </select>
            </label>
          </div>)}
        </div>
      </section>)}
    </div>
  </>;
}