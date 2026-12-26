// Minimal runtime surface from @tgcloud/cli 0.3.0, docs/tgcloud-sdk.md.
declare module 'sdk' {
  export const db: import('./lib/note.js').Database;
  export const api: {
    sendMessage(params: {
      chat_id: number;
      text: string;
      reply_markup: { inline_keyboard: { text: string; url: string }[][] };
    }): Promise<unknown>;
  };
  export class EndpointError extends Error {}
}

declare module 'sdk/db' {
  export function table<T extends Record<string, unknown>>(name: string, columns: T, keys?: (t: T) => unknown): unknown;
  export function primaryKey(options: { columns: unknown[] }): unknown;
  export function integer(name: string): { primaryKey(): unknown; notNull(): unknown };
  export function text(name: string): { notNull(): unknown };
}