import type { NewUser, User } from '##/platform/db/types';

import { and, eq, inArray, or } from 'drizzle-orm';

import { db } from '##/platform/db/client';
import { users } from '##/platform/db/schema';
import logger from '##/platform/logger';

export type UserNotificationToggle =
  | 'mentions'
  | 'merits'
  | 'modlogs'
  | 'track_topics'
  | 'onlyDirectMentions'
  | 'ignoreNestedQuotes'
  | 'newNotifications'
  | 'topics';

export interface FindOneUserConditions {
  user_id?: number;
  username?: string;
  telegram_id?: string;
  enable_mentions?: boolean;
  enable_merits?: boolean;
  enable_modlogs?: boolean;
  blocked?: boolean;
  is_group?: boolean;
}

export interface CreateUserInput {
  user_id?: number | null;
  username?: string | null;
  alternative_usernames?: string[];
  language?: string;
  telegram_id: string;
  enable_mentions: boolean;
  enable_merits: boolean;
  enable_modlogs?: boolean;
  enable_auto_track_topics?: boolean;
  enable_only_direct_mentions?: boolean;
  enable_ignore_nested_quotes?: boolean;
  enable_legacy_notifications?: boolean;
  enable_new_notifications?: boolean;
  blocked?: boolean;
  is_group?: boolean;
}

export type UpdateUserInput = Partial<Omit<NewUser, 'id' | 'created_at' | 'updated_at'>>;

export async function findOneUser(conditions: FindOneUserConditions): Promise<User | undefined> {
  const predicates = [];
  if (conditions.user_id !== undefined) predicates.push(eq(users.user_id, conditions.user_id));
  if (conditions.username !== undefined) predicates.push(eq(users.username, conditions.username));
  if (conditions.telegram_id !== undefined) {
    predicates.push(eq(users.telegram_id, conditions.telegram_id));
  }
  if (conditions.enable_mentions !== undefined) {
    predicates.push(eq(users.enable_mentions, conditions.enable_mentions));
  }
  if (conditions.enable_merits !== undefined) {
    predicates.push(eq(users.enable_merits, conditions.enable_merits));
  }
  if (conditions.enable_modlogs !== undefined) {
    predicates.push(eq(users.enable_modlogs, conditions.enable_modlogs));
  }
  if (conditions.blocked !== undefined) predicates.push(eq(users.blocked, conditions.blocked));
  if (conditions.is_group !== undefined) predicates.push(eq(users.is_group, conditions.is_group));

  const query = db.select().from(users);
  const rows = predicates.length
    ? await query.where(and(...predicates)).limit(1)
    : await query.limit(1);
  return rows[0];
}

export async function findUserByUserId(userId: number): Promise<User | undefined> {
  const rows = await db.select().from(users).where(eq(users.user_id, userId)).limit(1);
  return rows[0];
}

export async function findUserByTelegramId(telegramId: string): Promise<User | undefined> {
  const rows = await db.select().from(users).where(eq(users.telegram_id, telegramId)).limit(1);
  return rows[0];
}

export async function findUsersByTelegramIds(telegramIds: string[]): Promise<User[]> {
  if (!telegramIds.length) return [];
  return db.select().from(users).where(inArray(users.telegram_id, telegramIds));
}

export async function getUsersForPostAlerts(): Promise<User[]> {
  return db
    .select()
    .from(users)
    .where(
      and(
        or(eq(users.enable_mentions, true), eq(users.enable_auto_track_topics, true)),
        eq(users.blocked, false),
        eq(users.is_group, false),
      ),
    );
}

export async function getUsersWithMerits(): Promise<User[]> {
  return db
    .select()
    .from(users)
    .where(and(eq(users.enable_merits, true), eq(users.blocked, false), eq(users.is_group, false)));
}

export async function getUsersWithModlogs(): Promise<User[]> {
  return db
    .select()
    .from(users)
    .where(
      and(eq(users.enable_modlogs, true), eq(users.blocked, false), eq(users.is_group, false)),
    );
}

export async function findAllUsers(onlyUnblocked?: boolean): Promise<User[]> {
  if (onlyUnblocked) {
    return db.select().from(users).where(eq(users.blocked, false));
  }
  return db.select().from(users);
}

export async function createUser(data: CreateUserInput): Promise<User> {
  const values: NewUser = {
    ...data,
    alternative_usernames: data.alternative_usernames ?? [],
  };
  logger.info({ user: values }, '[createUser] Creating new user');
  const [created] = await db.insert(users).values(values).returning();
  return created;
}

export async function updateUserByTelegramId(
  telegramId: string,
  data: UpdateUserInput,
): Promise<User> {
  const existing = await findUserByTelegramId(telegramId);
  logger.info({ user: existing, data }, 'Updating user');

  if (!existing) {
    throw new Error(`User ${telegramId} not found while updating`);
  }

  const [updated] = await db
    .update(users)
    .set(data)
    .where(eq(users.telegram_id, telegramId))
    .returning();
  return updated;
}

export async function setUserBlocked(telegramId: string): Promise<User> {
  const [updated] = await db
    .update(users)
    .set({ blocked: true })
    .where(eq(users.telegram_id, telegramId))
    .returning();
  return updated;
}

export const MAX_ALTERNATIVE_USERNAMES = 5;

export async function setUserAlternativeUsername(
  telegramId: string,
  username: string,
): Promise<User> {
  const [updated] = await db
    .update(users)
    .set({ alternative_usernames: [username.trim()] })
    .where(eq(users.telegram_id, telegramId))
    .returning();
  return updated;
}

export async function addUserAlternativeUsername(
  telegramId: string,
  username: string,
): Promise<{
  status: 'created' | 'already_exists' | 'limit_reached' | 'not_found';
  usernames: string[];
}> {
  const existing = await findUserByTelegramId(telegramId);
  if (!existing) {
    return { status: 'not_found', usernames: [] };
  }

  const trimmed = username.trim();
  const current = existing.alternative_usernames ?? [];
  if (current.some((entry) => entry.toLowerCase() === trimmed.toLowerCase())) {
    return { status: 'already_exists', usernames: current };
  }
  if (current.length >= MAX_ALTERNATIVE_USERNAMES) {
    return { status: 'limit_reached', usernames: current };
  }

  const usernames = [...current, trimmed];
  await db
    .update(users)
    .set({ alternative_usernames: usernames })
    .where(eq(users.telegram_id, telegramId));
  return { status: 'created', usernames };
}

export async function removeUserAlternativeUsername(
  telegramId: string,
  username: string,
): Promise<{ removed: boolean; usernames: string[] }> {
  const existing = await findUserByTelegramId(telegramId);
  if (!existing) {
    return { removed: false, usernames: [] };
  }

  const target = username.trim().toLowerCase();
  const current = existing.alternative_usernames ?? [];
  const usernames = current.filter((entry) => entry.toLowerCase() !== target);
  if (usernames.length === current.length) {
    return { removed: false, usernames: current };
  }

  await db
    .update(users)
    .set({ alternative_usernames: usernames })
    .where(eq(users.telegram_id, telegramId));
  return { removed: true, usernames };
}

export async function updateUserNotification(
  telegramId: string,
  type: UserNotificationToggle,
  value: boolean,
): Promise<User> {
  const existing = await findUserByTelegramId(telegramId);
  if (!existing) {
    throw new Error(`User ${telegramId} not found while updating`);
  }

  const patch: UpdateUserInput = {};
  if (type === 'mentions') patch.enable_mentions = value;
  else if (type === 'merits') patch.enable_merits = value;
  else if (type === 'modlogs') patch.enable_modlogs = value;
  else if (type === 'track_topics') patch.enable_auto_track_topics = value;
  else if (type === 'onlyDirectMentions') patch.enable_only_direct_mentions = value;
  else if (type === 'ignoreNestedQuotes') patch.enable_ignore_nested_quotes = value;
  else if (type === 'newNotifications') patch.enable_new_notifications = value;
  else if (type === 'topics') patch.enable_topics = value;

  const [updated] = await db
    .update(users)
    .set(patch)
    .where(eq(users.telegram_id, telegramId))
    .returning();
  return updated;
}
