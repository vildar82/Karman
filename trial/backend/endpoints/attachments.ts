import { api, cache, db, EndpointError, InputFile } from 'sdk';
import { attachments, type FileRequest } from '../lib/attachments.js';

export default async function (input: FileRequest, ctx: { initData?: { user?: { id: number } } }) {
  const owner = ctx.initData?.user?.id;
  if (!owner) throw new EndpointError('Missing user');
  try {
    return await attachments(db, cache, async (chat_id, file, content) => {
      await api.sendDocument({
        chat_id, document: new InputFile(content, file.name, { type: file.type }), disable_content_type_detection: true,
      });
    }, owner, input);
  } catch { throw new EndpointError('Attachment unavailable'); }
}