import type { User } from '##/platform/db/types';

import { ADMIN_TELEGRAM_ID } from '##/platform/config/constants';

import type IMenuContext from './types/IMenuContext';
import type ISession from './types/ISession';

export function hydrateSessionFromUser(session: ISession, user: User, isGroup: boolean): void {
  session.username = user.username;
  session.userId = user.user_id;
  session.mentions = user.enable_mentions;
  session.merits = user.enable_merits;
  session.modlogs = user.enable_modlogs;
  session.track_topics = user.enable_auto_track_topics;
  session.onlyDirectMentions = user.enable_only_direct_mentions;
  session.ignoreNestedQuotes = user.enable_ignore_nested_quotes;
  session.newNotifications = user.enable_new_notifications;
  session.alternative_usernames = user.alternative_usernames;
  session.isGroup = isGroup;
}

export function isNotModifiedError(error: unknown): boolean {
  const err = error as { description?: string; message?: string } | null | undefined;
  return /message is not modified/i.test(err?.description || err?.message || '');
}

export function isAdmin(ctx: Pick<IMenuContext, 'chat'>): boolean {
  return String(ctx.chat?.id) === String(ADMIN_TELEGRAM_ID);
}
