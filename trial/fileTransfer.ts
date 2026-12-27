import { sha256 } from './backend/lib/archive';
import type { FileRequest, FileResponse, FileTarget } from './backend/lib/attachments';
import { byteLimit, bytes, format, matchesType, partSize, type FileInfo } from './backend/lib/file';

export type FileCall = (input: FileRequest) => Promise<FileResponse>;

export async function request(call: FileCall, input: FileRequest) {
  const result = await call(input);
  if (result.error) throw Error(result.error);
  return result;
}

export async function readFile(call: FileCall, target: FileTarget, file: FileInfo) {
  const length = Math.ceil(file.size / 3) * 4;
  let data = '';
  while (data.length < length) {
    const page = await request(call, { ...target, action: 'read', fileId: file.id, offset: data.length });
    if (page.data?.length !== Math.min(length - data.length, partSize)) throw Error('interrupted');
    data += page.data;
  }
  const raw = bytes(data);
  if (raw.length !== file.size || !matchesType(raw, file.type)) throw Error('invalid');
  return new Blob([raw], { type: file.type });
}

async function photo(file: File) {
  const url = URL.createObjectURL(file);
  const image = new Image();
  try {
    image.src = url;
    await image.decode();
    if (file.size <= byteLimit) return file;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d')!;
    for (const side of [1920, 1280, 960]) {
      const scale = Math.min(1, side / Math.max(image.naturalWidth, image.naturalHeight));
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>(done => canvas.toBlob(done, 'image/jpeg', .82));
      if (blob && blob.size <= byteLimit) {
        return new File([blob], file.name.replace(/\.[^.]+$/, '.jpg'), { type: 'image/jpeg' });
      }
    }
  } finally { URL.revokeObjectURL(url); }
  throw Error('large');
}

export async function uploadFile(call: FileCall, target: FileTarget, selected: File,
  progress: (value: number) => void) {
  const type = format(selected.name);
  if (!type || !selected.size || (selected.type && type !== selected.type)) throw Error('invalid');
  const image = type.startsWith('image/');
  if (selected.size > (image ? 16 * 1024 * 1024 : byteLimit)) throw Error('large');
  if (!matchesType(new Uint8Array(await selected.arrayBuffer()), type)) throw Error('invalid');
  const source = image ? await photo(selected) : selected;
  const file = { id: crypto.randomUUID(), name: source.name, type: format(source.name)!, size: source.size };
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = reject;
    reader.readAsDataURL(source);
  });
  const upload = { ...target, file, digest: await sha256(data) };
  for (let offset = 0; offset < data.length; offset += partSize) {
    const index = offset / partSize;
    const part = data.slice(offset, offset + partSize);
    const result = await request(call, { ...upload, action: 'part', index, data: part });
    if (result.received !== index) throw Error('interrupted');
    progress(Math.min(99, Math.floor((offset + partSize) * 100 / data.length)));
  }
  const result = await request(call, { ...upload, action: 'add' });
  if (result.revision !== target.revision + 1) throw Error('changed');
  return { file, revision: result.revision };
}

export function download(file: FileInfo, data: Blob) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([data], { type: 'application/octet-stream' }));
  link.download = file.name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}