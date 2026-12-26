import { db } from 'sdk';

type Identity = { id: number; is_bot: boolean };
type ManagedBotUpdated = { user?: Identity; bot?: Identity };
type Context = { update?: { managed_bot?: ManagedBotUpdated } };

export default async function managedBot(input: ManagedBotUpdated, ctx: Context) {
  const event = ctx?.update?.managed_bot;
  const creator = event?.user;
  const bot = event?.bot;
  if (creator?.is_bot !== false || bot?.is_bot !== true) return;
  if (input?.user?.id !== creator.id || input?.bot?.id !== bot.id) return;
  if (!Number.isSafeInteger(creator.id) || creator.id <= 0) return;
  if (!Number.isSafeInteger(bot.id) || bot.id <= 0 || bot.id === creator.id) return;

  // Telegram also sends this update on token or owner changes. Never transfer a registration.
  await db.run(
    `INSERT INTO managed_bots (bot, creator, disputed) VALUES (:bot, :creator, 0)
     ON CONFLICT (bot) DO UPDATE SET
       disputed = CASE WHEN managed_bots.creator <> excluded.creator THEN 1 ELSE disputed END,
       permission = -abs(permission)
     WHERE (managed_bots.creator <> excluded.creator AND disputed = 0) OR permission > 0`,
    { ':bot': bot.id, ':creator': creator.id });
}
