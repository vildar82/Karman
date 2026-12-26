type Identity = { id: number; is_bot: boolean };
type ManagedBot = { user: Identity; bot: Identity };

export function creationLink() {
  return 'https://t.me/newbot/karman_notes_bot';
}

// One local session. Only a trusted manager update can supply the candidate.
export function pairing(ownerId: number, managerId: number) {
  let candidate: number | undefined;
  let closed = false;

  return {
    managedBot({ user, bot }: ManagedBot) {
      if (candidate !== undefined) {
        // Token/ownership changes and duplicate delivery require fresh approval.
        if (bot.id === candidate) {
          closed = true;
          candidate = undefined;
        }
        return;
      }
      if (closed) return;
      if (user.is_bot !== false || user.id !== ownerId || !Number.isSafeInteger(ownerId) || ownerId <= 0) return;
      if (bot.is_bot !== true || !Number.isSafeInteger(bot.id) || bot.id <= 0 || bot.id === managerId) return;
      candidate = bot.id;
    },

    async approve(
      authenticatedOwner: number,
      selectedBot: number,
      manager: { getManagedBotToken(params: { user_id: number }): Promise<string> },
      localAgent: { getMe(token: string): Promise<Identity> },
    ) {
      if (closed || authenticatedOwner !== ownerId || candidate === undefined || selectedBot !== candidate) {
        return false;
      }
      closed = true;
      try {
        const token = await manager.getManagedBotToken({ user_id: candidate });
        if (!token || candidate !== selectedBot) return false;
        const me = await localAgent.getMe(token);
        return me.is_bot === true && me.id === candidate;
      } catch {
        return false;
      }
    },
  };
}
