import { minute, nextOccurrence, validRepeat, type Repeat } from './recurrence.js';

export const retention = 30 * 24 * 60 * 60 * 1000;
export type TrashItem = {
  kind: 'first' | 'note' | 'task';
  id: string;
  title: string | null;
  number?: number;
  revision: number;
  deleted: number;
};

export const sections = ['inbox', 'next', 'doing', 'waiting', 'backlog', 'archive'] as const;
export const milestones = ['implemented', 'merged', 'released', 'accepted'] as const;
export type Section = typeof sections[number];
export type Milestone = typeof milestones[number];

export type NoteRef = { key: string; title: string | null; revision: number };
export type Source = { key: string; revision: number; element?: string };
export type Link = { key: string; revision: number; element?: string };
export type Schedule = {
  dueAt?: number | null;
  repeat?: Repeat | null;
  reminder?: { at: number; language: 'ru' | 'en' } | null;
};
export type Fields = Schedule & {
  title: string;
  project: string;
  description: string;
  status: Section;
  proof: string;
  milestones: Milestone[];
};
export type Card = Fields & {
  nextId?: string;
  delivery?: 'sent' | 'retry' | 'failed' | 'unknown';
  id: string;
  number: number;
  revision: number;
  links: Link[];
  created: number;
  updated: number;
  completed: number | null;
  history: { at: number; proof: string }[];
};
export type StoredCard = Card & { operation: string; deleted: boolean | number };
export type Summary = Pick<Card, 'id' | 'number' | 'title' | 'project' | 'status' | 'links' |
  'revision' | 'updated' | 'dueAt' | 'repeat'>;
export type Board = { tasks: Summary[]; notes: NoteRef[] };
type Existing = { id: string; revision: number; operation: string };
export type Mutation =
  | Schedule & { action: 'create'; id: string; title: string; project?: string; description?: string;
      proof?: string; milestones?: Milestone[]; source?: Source }
  | Existing & (
    | { action: 'edit'; fields: Fields }
    | { action: 'attach'; source: Source }
    | { action: 'detach'; key: string; linkRevision: number }
    | { action: 'delete' }
    | { action: 'restore' }
  );
export type TaskRequest = { action: 'board' } | { action: 'read'; id: string } | Mutation;
export type Failure = { ok: false; error: 'missing' | 'conflict' | 'limit' | 'note' | 'invalid' };
export type Result = Failure | { ok: true; card: Card | null; replay?: true };
export type TaskApi = {
  board(): Promise<Board>;
  read(id: string): Promise<Card | null>;
  change(input: Mutation): Promise<Result>;
};

export function newFields(): Fields {
  return { title: '', description: '', project: '', status: 'inbox', milestones: [], proof: '' };
}

// Both agent clients accept partial edits. Reminder consent stays with the Mini App.
export function agentFields(card: Fields, patch: Partial<Fields>): Fields | undefined {
  const { title, description, status, project, milestones, proof, dueAt, repeat } = card;
  const fields = { title, description, status, project, milestones, proof, dueAt, repeat };
  if (!patch || !Object.keys(patch).length || Object.keys(patch).some(k => !Object.hasOwn(fields, k))) return;
  if (patch.status === 'archive' && (typeof patch.proof !== 'string' || !patch.proof.trim())) return;
  if (patch.dueAt !== undefined && patch.dueAt !== dueAt) {
    if (card.reminder) return;
    if (repeat && patch.repeat === undefined) {
      fields.repeat = patch.dueAt ? { ...repeat, monthDay: undefined, nextAt: undefined } : null;
    }
  }
  return { ...fields, ...patch };
}

export function isId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id);
}

function noteKey(key: string) {
  return typeof key === 'string' && /^(first|note):[A-Za-z0-9_-]{1,128}$/.test(key);
}

function sourceValid(s: Source) {
  return s && noteKey(s.key) && Number.isSafeInteger(s.revision) && s.revision >= 0 &&
    (s.element === undefined || (typeof s.element === 'string' && /^[\w-]{1,128}$/.test(s.element)));
}

function validText(value: string, max: number) {
  return typeof value === 'string' && value.length <= max;
}

function validMilestones(values: Milestone[]) {
  return Array.isArray(values) && values.length <= milestones.length && values.every(m => milestones.includes(m));
}

export function validSchedule({ dueAt, reminder, repeat }: Schedule) {
  if (dueAt != null && !minute(dueAt)) return false;
  if (repeat != null && (!dueAt || !validRepeat(repeat) || (repeat.nextAt && repeat.nextAt <= dueAt))) return false;
  return reminder == null || (!!dueAt && minute(reminder.at) && reminder.at <= dueAt &&
    (reminder.language === 'ru' || reminder.language === 'en') && Object.keys(reminder).length === 2);
}

// Missing fields are legacy writes. A changed deadline needs a new explicit reminder.
function schedule(input: Schedule, current?: StoredCard): Schedule {
  const dueAt = input.dueAt === undefined ? current?.dueAt : input.dueAt;
  const reminder = input.reminder === undefined && dueAt === current?.dueAt ? current?.reminder : input.reminder;
  const repeat = input.repeat === undefined ? current?.repeat : input.repeat;
  return { dueAt: dueAt ?? undefined, reminder: reminder ?? undefined, repeat: repeat ?? undefined };
}

export function validMutation(input: Mutation): boolean {
  if (!input || !isId(input.id)) return false;
  if (input.action === 'create') {
    return validSchedule(input) && validText(input.title, 200) && !!input.title.trim() &&
      (input.project === undefined || validText(input.project, 100)) &&
      (input.description === undefined || validText(input.description, 16000)) &&
      (input.proof === undefined || validText(input.proof, 2000)) &&
      (input.milestones === undefined || validMilestones(input.milestones)) &&
      (input.source === undefined || sourceValid(input.source));
  }
  if (!Number.isSafeInteger(input.revision) || input.revision < 1 || !isId(input.operation)) return false;
  if (input.action === 'attach') return !!sourceValid(input.source);
  if (input.action === 'detach') {
    return noteKey(input.key) && Number.isSafeInteger(input.linkRevision) && input.linkRevision > 0;
  }
  if (input.action !== 'edit') return input.action === 'delete' || input.action === 'restore';
  const f = input.fields;
  return !!f && validSchedule(f) && validText(f.title, 200) && !!f.title.trim() && validText(f.project, 100) &&
    validText(f.description, 16000) && validText(f.proof, 2000) && sections.includes(f.status) &&
    (f.status !== 'archive' || !!f.proof.trim()) && validMilestones(f.milestones);
}

export function summary(card: Card): Summary {
  const { id, title, project, number, status, updated, revision, links } = card;
  return { id, number, title, project, status, updated, revision, links, dueAt: card.dueAt, repeat: card.repeat };
}

export function visible<T extends Pick<Card, 'links'>>(card: T, notes: NoteRef[]): T {
  const keys = new Set(notes.map(n => n.key));
  return { ...card, links: card.links.filter(link => keys.has(link.key)) };
}

export function publicCard({ operation, deleted, ...card }: StoredCard): Card | null {
  if (card.dueAt == null) delete card.dueAt;
  if (card.reminder == null) delete card.reminder;
  if (card.repeat == null) delete card.repeat;
  return deleted ? null : card;
}

export function sourceOf(input: Mutation) {
  return input.action === 'attach' || input.action === 'create' ? input.source : undefined;
}

export function hasElement(elements: { id: string; isDeleted?: boolean }[], id: string) {
  return elements.some(element => element.id === id && !element.isDeleted);
}

function link(source: Source, revision: number): Link {
  return source.element ? { key: source.key, element: source.element, revision } : { key: source.key, revision };
}

// A card, its links and its change token are one compare-and-swap unit.
export function prepare(input: Mutation, current: StoredCard | undefined, now: number): StoredCard | Result {
  if (!validMutation(input)) return { ok: false, error: 'invalid' };
  const operation = input.action === 'create' ? input.id : input.operation;
  if (current?.operation === operation && !!current.deleted === (input.action === 'delete') &&
      (input.action === 'create' ? current.revision === 1 : current.revision === input.revision + 1)) {
    return { ok: true, card: publicCard(current), replay: true };
  }
  if (input.action === 'create') {
    if (current) return { ok: false, error: 'conflict' };
    if (input.reminder && input.reminder.at <= now) return { ok: false, error: 'invalid' };
    return {
      ...schedule(input),
      ...newFields(), id: input.id, number: 0, operation, revision: 1, created: now, updated: now,
      title: input.title.trim(), project: input.project?.trim() ?? '', description: input.description ?? '',
      proof: input.proof?.trim() ?? '', milestones: [...new Set(input.milestones ?? [])],
      links: input.source ? [link(input.source, 1)] : [], deleted: false, completed: null, history: [],
    };
  }
  if (input.action === 'restore') {
    if (!current || typeof current.deleted !== 'number' || current.deleted <= 1 ||
        current.deleted + retention <= now) return { ok: false, error: 'missing' };
    if (input.revision !== current.revision) return { ok: false, error: 'conflict' };
    const reminder = current.reminder && current.reminder.at > now ? current.reminder : undefined;
    return { ...current, reminder, operation, revision: current.revision + 1, updated: now, deleted: false };
  }
  if (!current || current.deleted) return { ok: false, error: 'missing' };
  if (current.revision !== input.revision) return { ok: false, error: 'conflict' };
  const revision = current.revision + 1;
  const next = { ...current, operation, revision, updated: Math.max(now, current.updated + 1) };
  if (input.action === 'delete') {
    return { ...next, deleted: now };
  }
  if (input.action === 'attach') {
    if (current.links.some(l => l.key === input.source.key)) return { ok: true, card: publicCard(current) };
    return { ...next, links: [...current.links, link(input.source, revision)] };
  }
  if (input.action === 'detach') {
    const links = current.links.filter(l => l.key !== input.key || l.revision !== input.linkRevision);
    if (links.length === current.links.length) return { ok: false, error: 'conflict' };
    return { ...next, links };
  }
  const { title, project, description, status, proof, milestones } = input.fields;
  const dates = schedule(input.fields, current);
  if (current.repeat && input.fields.repeat === undefined && dates.dueAt !== current.dueAt) {
    return { ok: false, error: 'conflict' };
  }
  if (dates.repeat && (current.status === 'archive' || current.nextId || !validSchedule(dates))) {
    return { ok: false, error: 'invalid' };
  }
  if (dates.reminder && dates.reminder.at !== current.reminder?.at &&
      (dates.reminder.at <= now || (status === 'archive' && !dates.repeat))) return { ok: false, error: 'invalid' };
  if (current.status === 'archive' && status !== 'archive' && dates.reminder && dates.reminder.at <= now) {
    dates.reminder = undefined;
  }
  const completed = status === 'archive' ? current.completed ?? next.updated : null;
  const record = completed && (!current.completed || proof.trim() !== current.proof);
  return {
    ...next, ...dates, title: title.trim(), project: project.trim(), description, status, proof: proof.trim(),
    completed, milestones: [...new Set(milestones)],
    history: record ? [...current.history, { at: next.updated, proof: proof.trim() }] : current.history,
  };
}

// Only a fresh completion consumes the rule. Retries, trash and archive edits never schedule work.
export function planChange(input: Mutation, current: StoredCard | undefined, now: number):
    Result | { card: StoredCard; following?: StoredCard } {
  const card = prepare(input, current, now);
  if ('ok' in card) return card;
  if (input.action !== 'edit' || card.status !== 'archive' || !card.repeat) return { card };
  const occurrence = nextOccurrence(card.dueAt!, card.repeat, now);
  if (!occurrence) return { ok: false, error: 'invalid' };
  const id = crypto.randomUUID();
  const { title, project, description, links, reminder } = card;
  const following: StoredCard = {
    ...newFields(), ...occurrence, id, operation: id, number: 0, title, project, description,
    links: links.map(link => ({ ...link, revision: 1 })),
    created: now, updated: card.updated, deleted: false, completed: null, revision: 1, history: [],
    reminder: reminder && { ...reminder, at: occurrence.dueAt - (card.dueAt! - reminder.at) },
  };
  return { card: { ...card, nextId: id, repeat: undefined, reminder: undefined }, following };
}