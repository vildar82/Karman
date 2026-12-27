import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export class DrawingError extends Error {}

function check(ok, message = 'Invalid drawing item or unknown field') {
  if (!ok) throw new DrawingError(message);
}

function fields(value, allowed) {
  check(value && typeof value === 'object' && !Array.isArray(value));
  check(Object.keys(value).every(k => allowed.split(' ').includes(k)));
}

function name(value) {
  return typeof value === 'string' && /^[a-zA-Z][\w-]{0,31}$/.test(value);
}

function integer(n, min = 0, max = 5000) {
  return Number.isSafeInteger(n) && n >= min && n <= max;
}

function endpoint(shape, other) {
  const x = shape.x + shape.width / 2, y = shape.y + shape.height / 2;
  const dx = other.x + other.width / 2 - x, dy = other.y + other.height / 2 - y;
  const u = Math.abs(2 * dx / shape.width), v = Math.abs(2 * dy / shape.height);
  const radius = shape.type === 'ellipse' ? Math.hypot(u, v) : shape.type === 'diamond' ? u + v : Math.max(u, v);
  const scale = 1 / radius + 6 / Math.hypot(dx, dy);
  return [x + dx * scale, y + dy * scale];
}

// Only numeric geometry, validated colors and escaped text can enter this local SVG.
function render(items) {
  const shapes = new Map(), body = [];
  let left = 0, top = 0, right = 0, bottom = 0;
  function bounds(x, y) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }

  const packed = items.map(item => {
    check(item && typeof item === 'object');
    const { type, x, y, x2, y2, id, width, height, from, to, text = null, size = 20,
      stroke = null, fill = null, group = null } = item;
    check(group === null || name(group));
    check([stroke, fill].every(c => c === null || (typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c))));
    check(integer(size, 12, 72), 'Font size must be 12–72');
    const ink = stroke ?? '#1b1b1f';
    const style = ' stroke="' + ink + '" stroke-width="2" fill="' + (fill ?? 'none') + '"';

    function label(cx, cy, centered = true) {
      if (text === null && centered) return;
      check(typeof text === 'string' && text.trim() && text.length <= 400 &&
        !/[\x00-\x09\x0b-\x1f\ufffe\uffff]/.test(text) && text.isWellFormed(), 'Invalid label');
      const lines = text.split('\n'), h = size * 1.25;
      const w = Math.ceil(Math.max(...lines.map(line => line.length)) * size * 0.65);
      check(lines.length <= 12 && w <= 5000, 'Label too large');
      if (type === 'arrow') {
        check(cy >= lines.length * h / 2, 'Move the arrow down to fit its label');
      } else if (centered) {
        const ratio = type === 'diamond' ? 0.5 : type === 'ellipse' ? 0.7 : 1;
        check(w + 10 <= width * ratio && h * lines.length + 10 <= height * ratio, 'Enlarge the shape for its label');
      }
      const start = centered ? cy - h * lines.length / 2 : cy;
      const anchor = centered ? 'middle' : 'start';
      const l = centered ? cx - w / 2 : cx;
      bounds(l, start);
      bounds(l + w, start + lines.length * h);
      for (const [i, line] of lines.entries()) {
        const escaped = line.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
        const halo = type === 'arrow' ? ' stroke="white" stroke-width="6" paint-order="stroke"' : '';
        body.push('<text x="' + cx + '" y="' + (start + h * (i + 0.5)) + '" text-anchor="' + anchor +
          '" dominant-baseline="central" font-size="' + size + '" fill="' + ink + '"' + halo +
          ' xml:space="preserve">' + escaped + '</text>');
      }
    }

    const common = 'type stroke group ';
    if (type === 'arrow' || type === 'line') {
      fields(item, common + (type === 'arrow' ? 'from to text size' : 'x y x2 y2'));
      let a = [x, y], b = [x2, y2];
      if (type === 'arrow') {
        const s = shapes.get(from), t = shapes.get(to);
        check(s && t && (s.x + s.width + 32 <= t.x || t.x + t.width + 32 <= s.x ||
          s.y + s.height + 32 <= t.y || t.y + t.height + 32 <= s.y), 'Use two earlier shapes with a gap of 32+');
        a = endpoint(s, t);
        b = endpoint(t, s);
      } else {
        check([...a, ...b].every(n => integer(n)) && (x !== x2 || y !== y2));
      }
      bounds(...a);
      bounds(...b);
      body.push('<path d="M' + a.join(' ') + ' L' + b.join(' ') + '"' + style + '/>');
      if (type === 'line') return [type, x, y, x2, y2, stroke, group];
      const degrees = Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI;
      body.push('<path transform="translate(' + b.join(' ') + ') rotate(' + degrees +
        ')" d="M-12 -6 L0 0 L-12 6"' + style + '/>');
      label((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
      return [type, from, to, text, size, stroke, group];
    }

    check(integer(x) && integer(y), 'Coordinates must be integers from 0 to 5000');
    const base = common + 'x y text size ';
    if (type === 'text') {
      fields(item, base);
      label(x, y, false);
      return [type, x, y, text, size, stroke, group];
    }
    fields(item, base + 'id width height fill');
    check(name(id) && !shapes.has(id), 'Invalid or duplicate shape id');
    check(integer(width, 20, 2000) && integer(height, 20, 2000), 'Dimensions must be integers from 20 to 2000');
    shapes.set(id, item);
    bounds(x, y);
    bounds(x + width, y + height);
    const cx = x + width / 2, cy = y + height / 2;
    if (type === 'rectangle') {
      body.push('<rect x="' + x + '" y="' + y + '" width="' + width + '" height="' + height + '"' + style + '/>');
    } else if (type === 'ellipse') {
      body.push('<ellipse cx="' + cx + '" cy="' + cy + '" rx="' + width / 2 +
        '" ry="' + height / 2 + '"' + style + '/>');
    } else {
      check(type === 'diamond');
      const points = [[cx, y], [x + width, cy], [cx, y + height], [x, cy]];
      body.push('<polygon points="' + points.map(p => p.join(',')).join(' ') + '"' + style + '/>');
    }
    label(cx, cy);
    return [type, id, x, y, width, height, text, size, fill, stroke, group];
  });
  const view = [left - 20, top - 20, right - left + 40, bottom - top + 40];
  const scale = Math.min(1, 2400 / Math.max(view[2], view[3]));
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" font-family="Arial,sans-serif" viewBox="' + view.join(' ') +
    '" width="' + Math.ceil(view[2] * scale) + '" height="' + Math.ceil(view[3] * scale) + '">' +
    '<rect x="' + view[0] + '" y="' + view[1] + '" width="' + view[2] + '" height="' + view[3] + '" fill="white"/>' +
    body.join('') + '</svg>';
  return { packed, svg };
}

export function prepare(input, args) {
  const { request, revision, title, key, items } = input;
  const create = revision === 0;
  fields(input, 'op request revision items ' + (create ? 'title' : 'key'));
  check(typeof request === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(request),
    'Use one stable lowercase UUID for request');
  if (create) {
    check(typeof title === 'string' && title.trim() && title.length <= 120 && title.isWellFormed() &&
      !/[\x00-\x1f]/.test(title), 'Use a title of up to 120 characters with revision 0');
  } else {
    check(Number.isSafeInteger(revision) && revision > 0 && typeof key === 'string' &&
      /^(first|note):[\w-]{1,128}$/.test(key), 'Use an existing key with its exact positive revision');
  }
  check(Array.isArray(items) && items.length >= 1 && items.length <= 80, 'Use 1–80 items');
  const { packed, svg } = render(items);
  const command = { op: 'draw', request, revision, title, key, items: packed };
  const wire = '/k ' + JSON.stringify(command);
  check(wire.length <= 4096, 'Drawing exceeds 4096 characters after packing. Nothing sent. Simplify the drawing.');
  const prepared = createHash('sha256').update(wire).digest('hex');
  if (args.length) {
    check(args.length === 2 && args[0] === '--write' && args[1] === prepared,
      'Preview the exact drawing first, then use --write with its prepared digest');
    return { command };
  }
  const path = join(mkdtempSync(join(tmpdir(), 'karman-')), 'preview.svg');
  writeFileSync(path, svg, { mode: 0o600, flag: 'wx' });
  return { preview: { svg: path, prepared, key: key ?? 'note:' + request, revision, characters: wire.length } };
}