// Minimal runtime surface from @tgcloud/cli 0.3.0, docs/tgcloud-sdk.md.
declare module 'sdk' {
  export const tasks: { enqueue(name: string, input: { after?: number }): Promise<void> };
  export const db: import('./lib/note.js').Database;
  export const cache: import('./lib/attachments.js').UploadCache;
  export class InputFile {
    constructor(bytes: Uint8Array, filename: string, options: { type: string });
  }
  export const api: {
    getMe(params: object): Promise<{ id: number }>;
    sendDocument(params: { chat_id: number; document: InputFile; disable_content_type_detection: boolean }):
      Promise<unknown>;
    getChat(params: { chat_id: number }): Promise<{ id: number; username?: string }>;
    answerCallbackQuery(params: { callback_query_id: string; text: string }): Promise<unknown>;
    editMessageText(params: { chat_id: number; message_id: number; text: string }): Promise<unknown>;
    sendMessage(params: {
      chat_id: number;
      text: string;
      link_preview_options?: { is_disabled: boolean };
      protect_content?: boolean;
      reply_markup?: { inline_keyboard: ({ text: string; url: string } | { text: string; copy_text: { text: string } } | { text: string; callback_data: string })[][] };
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