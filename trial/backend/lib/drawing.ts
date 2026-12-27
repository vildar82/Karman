import { note, type Database } from './note.js';
import { sha256 } from './archive.js';

type Command = {
  request: string; revision?: number; key?: string; title?: string; items?: unknown;
};
type Existing = {
  id: string; y: number; height?: number; width?: number; angle?: number; isDeleted?: boolean;
  points?: number[][]; groupIds?: string[];
};
type Row = { revision: number; title: string | null; content: string };
type Box = { x: number; y: number; width: number; height: number };
type Shape = Box & { id: string; type: string; boundElements: { type: string; id: string }[] };
const invalid = { error: 'invalid' };
const conflict = { error: 'conflict' };

function check(condition: unknown): asserts condition {
  if (!condition) throw Error('Invalid drawing');
}

function name(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z][\w-]{0,31}$/.test(value);
}

function integer(n: number, min = 0, max = 5000) {
  return Number.isSafeInteger(n) && n >= min && n <= max;
}

function color(value: unknown, fallback: string) {
  if (value === null) return fallback;
  check(typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value));
  return value;
}

function bottom(e: Existing) {
  if (e.isDeleted) return -32;
  const h = Math.abs(e.height ?? 0), w = Math.abs(e.width ?? 0);
  const y = e.y ?? 0;
  let end = y + h;
  if (e.points) for (const point of e.points) end = Math.max(end, y + point[1]);
  if (e.angle) end += Math.hypot(w, h) / 2;
  check(Number.isFinite(end) && Math.abs(end) <= 1000000);
  return end;
}

// Intersect the centre line with each outline. Excalidraw keeps the gap during a drag.
function endpoint(shape: Shape, other: Shape) {
  const x = shape.x + shape.width / 2, y = shape.y + shape.height / 2;
  const dx = other.x + other.width / 2 - x, dy = other.y + other.height / 2 - y;
  const u = Math.abs(2 * dx / shape.width), v = Math.abs(2 * dy / shape.height);
  const radius = shape.type === 'ellipse' ? Math.hypot(u, v) : shape.type === 'diamond' ? u + v : Math.max(u, v);
  const scale = 1 / radius + 6 / Math.hypot(dx, dy);
  return [x + dx * scale, y + dy * scale];
}

function build(items: unknown, prefix: string, top: number) {
  check(Array.isArray(items) && items.length > 0 && items.length <= 80);
  const elements: object[] = [];
  const shapes = new Map<string, Shape>();
  const updated = Date.now();

  function element(type: string, box: Box, stroke: unknown, group: unknown, fill: unknown = null) {
    check(group === null || name(group));
    const serial = elements.length + 1;
    return {
      type, id: prefix + serial, ...box, angle: 0, strokeColor: color(stroke, '#1b1b1f'),
      backgroundColor: color(fill, 'transparent'), fillStyle: 'solid', strokeWidth: 2,
      strokeStyle: 'solid', roughness: 0, opacity: 100, groupIds: group ? [prefix + 'g-' + group] : [],
      frameId: null, roundness: null, seed: serial, version: 1, versionNonce: serial, isDeleted: false,
      boundElements: [] as Shape['boundElements'], updated, link: null, locked: false,
    };
  }

  function label(text: string, size: number, stroke: unknown, group: unknown, x: number, y: number, parent?: Shape) {
    check(integer(size, 12, 72));
    if (parent && text === null) return;
    check(typeof text === 'string' && text.trim() && text.length <= 400 &&
      !/[\x00-\x09\x0b-\x1f\ufffe\uffff\ud800-\udfff]/u.test(text));
    const lines = text.split('\n');
    check(lines.length <= 12);
    const width = Math.ceil(Math.max(...lines.map(line => line.length)) * size * 0.65);
    const height = lines.length * size * 1.25;
    check(width <= 5000);
    if (parent) {
      const ratio = parent.type === 'diamond' ? 0.5 : parent.type === 'ellipse' ? 0.7 : 1;
      if (parent.type === 'arrow') check(y - height / 2 >= top);
      else check(width + 10 <= parent.width * ratio && height + 10 <= parent.height * ratio);
      x -= width / 2;
      y -= height / 2;
    }
    const base = element('text', { x, y, width, height }, stroke, group);
    parent?.boundElements.push({ type: 'text', id: base.id });
    elements.push({ ...base, text, originalText: text, fontSize: size, fontFamily: 2, lineHeight: 1.25,
      textAlign: parent ? 'center' : 'left', verticalAlign: parent ? 'middle' : 'top',
      autoResize: true, containerId: parent?.id ?? null });
  }

  for (const item of items) {
    check(Array.isArray(item));
    const [type, a, b] = item;
    if (type === 'text') {
      const [, x, y, text, size, stroke, group] = item;
      check(item.length === 7 && integer(x) && integer(y));
      label(text, size, stroke, group, x + 32, y + top);
    } else if (type === 'arrow' || type === 'line') {
      check(item.length === 7);
      const [, , , text, size, stroke, group] = item;
      let start, end, from, to;
      if (type === 'arrow') {
        from = shapes.get(a);
        to = shapes.get(b);
        check(from && to && (from.x + from.width + 32 <= to.x || to.x + to.width + 32 <= from.x ||
          from.y + from.height + 32 <= to.y || to.y + to.height + 32 <= from.y));
        start = endpoint(from, to);
        end = endpoint(to, from);
      } else {
        const [, x, y, x2, y2] = item;
        check([x, y, x2, y2].every(n => integer(n)) && (x !== x2 || y !== y2));
        start = [x + 32, y + top];
        end = [x2 + 32, y2 + top];
      }
      const [x, y] = start, dx = end[0] - x, dy = end[1] - y;
      const base = element(type, { x, y, width: Math.abs(dx), height: Math.abs(dy) }, stroke, group);
      const bind = (shape?: Shape) => {
        if (!shape) return null;
        shape.boundElements.push({ type: 'arrow', id: base.id });
        return { elementId: shape.id, focus: 0, gap: 6 };
      };
      elements.push({ ...base, points: [[0, 0], [dx, dy]], startBinding: bind(from), endBinding: bind(to),
        startArrowhead: null, endArrowhead: to ? 'arrow' : null, lastCommittedPoint: null, elbowed: false });
      if (to) label(text, size, stroke, group, x + dx / 2, y + dy / 2, base);
    } else {
      const [, id, x, y, width, height, text, size, fill, stroke, group] = item;
      check(item.length === 11 && ['rectangle', 'ellipse', 'diamond'].includes(type) &&
        name(id) && !shapes.has(id) && integer(x) && integer(y) &&
        integer(width, 20, 2000) && integer(height, 20, 2000));
      const shape = element(type, { x: x + 32, y: y + top, width, height }, stroke, group, fill);
      shapes.set(id, shape);
      elements.push(shape);
      label(text, size, stroke, group, shape.x + width / 2, shape.y + height / 2, shape);
    }
  }
  return elements;
}

export async function draw(db: Database, owner: number, c: Command) {
  const { request, key, title, revision, items } = c;
  const create = revision === 0;
  if (Object.keys(c).some(k => !['op', 'request', 'key', 'title', 'revision', 'items'].includes(k)) ||
      !Number.isSafeInteger(revision) || revision === undefined || revision < 0) return invalid;
  if (create) {
    if (key !== undefined || typeof title !== 'string' || !title.trim() || title.length > 120 ||
        /[\x00-\x1f\ud800-\udfff]/u.test(title)) return invalid;
  } else if (title !== undefined || typeof key !== 'string' || !/^(first|note):[\w-]{1,128}$/.test(key)) {
    return invalid;
  }
  const legacy = key?.startsWith('first:');
  const id = key?.split(':')[1] ?? request;
  const old = await note(db, owner, { action: legacy ? 'load' : 'open', id }) as Row | null;
  if (!create && !old) return { error: 'missing' };
  const doc = old ? JSON.parse(old.content) : { version: 1, elements: [] };
  if (doc.version !== 1 || !Array.isArray(doc.elements)) return invalid;
  const elements: Existing[] = doc.elements;
  // An exact retry can be recognized without changing the versioned document or storing an operation log.
  const operation = request + '-';
  const hash = await sha256(JSON.stringify([key, title, revision, items]));
  const prefix = operation + hash.slice(0, 24) + '-';
  const receipt = { key: key ?? 'note:' + id, revision: revision + 1 };
  if (old?.revision === receipt.revision && elements.some(e => e.id === prefix + '1')) {
    return { ...receipt, replay: true };
  }
  if ((old?.revision ?? 0) !== revision || elements.some(e =>
    e.id.startsWith(operation) || e.groupIds?.some(g => g.startsWith(operation)))) return conflict;
  try {
    const top = elements.reduce((y, e) => Math.max(y, bottom(e) + 64), 32);
    doc.elements.push(...build(items, prefix, top));
  } catch {
    return invalid;
  }
  const content = JSON.stringify(doc);
  if (new TextEncoder().encode(content).length > 1048576) return { error: 'too-large' };
  const result = await note(db, owner, { action: legacy ? 'save' : 'put', id, revision, content,
    title: title ?? old?.title ?? '' }) as { revision?: number };
  return result.revision === receipt.revision ? receipt : conflict;
}