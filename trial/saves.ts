import type { Request } from './backend/lib/note';

export type Note = { id: string; revision: number; content: string; title: string; legacy: boolean };
export type Status = 'saved' | 'saving' | 'failed' | 'conflict' | 'revoked' | 'unsupported';

export function createSaves(initial: Note, send: (input: Request) => Promise<unknown>,
  report: (status: Status) => void) {
  let current = initial;
  let sending = false;
  let paused = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function flush() {
    if (sending || paused) return;
    sending = true;
    const snapshot = current;
    report('saving');
    try {
      const { id, revision, content, title, legacy } = snapshot;
      const result = await send({ action: legacy ? 'updateFirst' : 'put', id, revision, content, title }) as
        { conflict?: boolean; revoked?: boolean; unsupported?: boolean; id?: string; revision?: number };
      if (result.unsupported) {
        paused = true;
        report('unsupported');
        return;
      }
      if (result.conflict || result.revoked) {
        paused = true;
        report(result.revoked ? 'revoked' : 'conflict');
        return;
      }
      if (result.id !== id || result.revision !== revision + 1) throw Error('Invalid acknowledgement');
      const changed = current !== snapshot;
      current = { ...current, revision: result.revision };
      if (!changed) report('saved');
      else timer = setTimeout(flush, 0);
    } catch {
      paused = true;
      report('failed');
    } finally {
      sending = false;
    }
  }

  return {
    change(patch: Partial<Pick<Note, 'title' | 'content'>>) {
      current = { ...current, ...patch };
      if (paused || sending) return;
      report('saving');
      clearTimeout(timer);
      timer = setTimeout(flush, 450);
    },
    target() { return current; },
    filesChanged(revision: number) { current = { ...current, revision }; },
    retry() {
      paused = false;
      void flush();
    },
    copy(title: string) {
      current = { ...current, id: crypto.randomUUID(), revision: 0, legacy: false, title };
      paused = false;
      void flush();
    },
    cancel() { clearTimeout(timer); },
  };
}