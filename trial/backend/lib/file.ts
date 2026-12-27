import { isId } from './taskModel.js';

export const fileLimit = 5;
export const byteLimit = 720 * 1024;
export const partSize = 60000;
// Count encoded bytes including metadata. Reserve another budget for restoring copies.
export const storageLimit = 5 * 1024 * 1024;
export const storageUsed = `(SELECT coalesce(sum(length(CAST(files AS BLOB))),0) FROM (
  SELECT files FROM notes WHERE owner=:owner
  UNION ALL SELECT files FROM trial_notes WHERE owner=:owner
  UNION ALL SELECT files FROM task_cards WHERE owner=:owner))`;
export const formats = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', txt: 'text/plain', pdf: 'application/pdf',
};
export type FileInfo = { id: string; name: string; type: string; size: number };
export type StoredFile = FileInfo & { data: string };

export function format(name: string) {
  if (typeof name !== 'string' || name.length > 120 || name !== name.trim() ||
    /[\\/:*?"<>|\p{Cc}\p{Cf}]/u.test(name) || /^(con|prn|aux|nul|com\d|lpt\d)\./i.test(name)) return;
  const suffix = /^.+\.(jpe?g|png|txt|pdf)$/i.exec(name)?.[1];
  if (suffix) return formats[suffix.toLowerCase() as keyof typeof formats];
}

export function bytes(data: string) {
  // Serverless has fromBase64 but no atob. Older WebViews have atob only.
  if ('fromBase64' in Uint8Array) {
    return (Uint8Array.fromBase64 as (s: string) => Uint8Array<ArrayBuffer>)(data);
  }
  return Uint8Array.from(atob(data), ch => ch.charCodeAt(0));
}

function dimensions(w: number, h: number) {
  return w > 0 && h > 0 && w <= 12000 && h <= 12000 && w * h <= 24000000;
}

export function matchesType(data: Uint8Array, type: string) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const n = data.length;
  if (type === 'image/png') {
    return n >= 57 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a &&
      view.getUint32(8) === 13 && view.getUint32(12) === 0x49484452 && view.getUint32(n - 8) === 0x49454e44 &&
      dimensions(view.getUint32(16), view.getUint32(20));
  }
  if (type === 'image/jpeg') {
    if (n < 16 || view.getUint16(0) !== 0xffd8 || view.getUint16(n - 2) !== 0xffd9) return false;
    for (let i = 2; i + 9 < n && data[i] === 0xff;) {
      const marker = data[i + 1];
      const length = view.getUint16(i + 2);
      if (length < 2 || i + 2 + length > n) return false;
      if ([0xc0, 0xc1, 0xc2].includes(marker)) {
        return length >= 11 && dimensions(view.getUint16(i + 7), view.getUint16(i + 5));
      }
      i += 2 + length;
    }
    return false;
  }
  if (type === 'application/pdf') {
    const decoder = new TextDecoder();
    return /^%PDF-[12]\.\d/.test(decoder.decode(data.slice(0, 8))) &&
      /%%EOF\s*$/.test(decoder.decode(data.slice(-1024)));
  }
  if (type !== 'text/plain' || !n || data.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(data);
    return true;
  } catch { return false; }
}

export function validFile(file: StoredFile) {
  if (!file || Object.keys(file).sort().join() !== 'data,id,name,size,type' || !isId(file.id) ||
      !file.type || file.type !== format(file.name) || !Number.isSafeInteger(file.size) ||
      file.size <= 0 || file.size > byteLimit || typeof file.data !== 'string' ||
      file.data.length !== Math.ceil(file.size / 3) * 4 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(file.data)) return false;
  const raw = bytes(file.data);
  return raw.length === file.size && matchesType(raw, file.type);
}