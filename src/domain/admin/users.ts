import { and, desc, eq, ilike, or, sql } from 'drizzle-orm';

import { findAdvancedMatchesByTelegramId } from '##/domain/tracking/advanced-matches';
import { findIgnoredBoardsByTelegramId } from '##/domain/tracking/ignored-boards';
import { findIgnoredTopicsByTelegramId } from '##/domain/tracking/ignored-topics';
import { findTrackedBoardsByTelegramId } from '##/domain/tracking/tracked-boards';
import { findTrackedPhrases } from '##/domain/tracking/tracked-phrases';
import {
  findTrackedTopicsByTelegramId,
  findTrackedTopicUsers,
} from '##/domain/tracking/tracked-topics';
import { findTrackedUsersByTelegramId } from '##/domain/tracking/tracked-users';
import { findIgnoredUsersByTelegramId } from '##/domain/users/ignored-users';
import { findUserByTelegramId } from '##/domain/users/users';
import { db } from '##/platform/db/client';
import { notifications, telegramTopics, users } from '##/platform/db/schema';

import { listAdminNotifications } from './notifications';

interface SearchAdminUsersParams {
  query?: string;
  blocked?: boolean;
  isGroup?: boolean;
  limit?: number;
  offset?: number;
}

export async function searchAdminUsers(params: SearchAdminUsersParams = {}) {
  const limit = Math.max(1, Math.min(100, Math.floor(params.limit ?? 50)));
  const offset = Math.max(0, Math.floor(params.offset ?? 0));
  const queryText = (params.query ?? '').trim();

  const predicates = [];
  if (params.blocked !== undefined) {
    predicates.push(eq(users.blocked, params.blocked));
  }
  if (params.isGroup !== undefined) {
    predicates.push(eq(users.is_group, params.isGroup));
  }
  if (queryText) {
    const pattern = `%${queryText}%`;
    const conditions = [
      ilike(users.username, pattern),
      sql`EXISTS (SELECT 1 FROM unnest(${users.alternative_usernames}) alt WHERE alt ILIKE ${pattern})`,
    ];
    if (/^-?\d+$/.test(queryText)) {
      conditions.push(eq(users.telegram_id, queryText));
      const num = Number(queryText);
      if (Number.isInteger(num) && num >= -2147483648 && num <= 2147483647) {
        conditions.push(eq(users.user_id, num));
      }
    }
    predicates.push(or(...conditions));
  }

  const base = db
    .select()
    .from(users)
    .orderBy(desc(users.updated_at), desc(users.created_at), desc(users.telegram_id))
    .limit(limit + 1)
    .offset(offset);

  const rows = predicates.length ? await base.where(and(...predicates)) : await base;
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;

  return { items, hasMore, limit, offset };
}

export async function getAdminUserDetail(telegramId: string) {
  const user = await findUserByTelegramId(telegramId);
  if (!user) return null;

  const [
    trackedTopicsList,
    trackedTopicUsersList,
    trackedBoardsList,
    trackedUsersList,
    trackedPhrasesList,
    advancedMatchesList,
    ignoredUsersList,
    ignoredTopicsList,
    ignoredBoardsList,
    telegramTopicRows,
    recentNotifications,
    [activity],
  ] = await Promise.all([
    findTrackedTopicsByTelegramId(telegramId),
    findTrackedTopicUsers({ telegram_id: telegramId }),
    findTrackedBoardsByTelegramId(telegramId),
    findTrackedUsersByTelegramId(telegramId),
    findTrackedPhrases({ telegram_id: telegramId }),
    findAdvancedMatchesByTelegramId(telegramId),
    findIgnoredUsersByTelegramId(telegramId),
    findIgnoredTopicsByTelegramId(telegramId),
    findIgnoredBoardsByTelegramId(telegramId),
    db.select().from(telegramTopics).where(eq(telegramTopics.telegram_id, telegramId)),
    listAdminNotifications({ telegramId, limit: 30 }),
    db
      .select({
        day: sql<number>`count(*) filter (where ${notifications.created_at} >= (now() at time zone 'UTC') - interval '24 hours')::int`,
        week: sql<number>`count(*)::int`,
      })
      .from(notifications)
      .where(
        and(
          eq(notifications.telegram_id, telegramId),
          sql`${notifications.created_at} >= (now() at time zone 'UTC') - interval '7 days'`,
        ),
      ),
  ]);

  const whitelistsByTopic = new Map<number, string[]>();
  for (const row of trackedTopicUsersList) {
    const list = whitelistsByTopic.get(row.tracked_topic_id) ?? [];
    list.push(row.username);
    whitelistsByTopic.set(row.tracked_topic_id, list);
  }

  return {
    user,
    trackedTopics: trackedTopicsList.map((topic) => ({
      topic_id: topic.topic_id,
      post_id: topic.post_id,
      title: topic.post?.title ?? null,
      authorWhitelist: whitelistsByTopic.get(topic.topic_id) ?? [],
    })),
    trackedBoards: trackedBoardsList.map((row) => ({
      board_id: row.board_id,
      board_name: row.board?.name ?? null,
    })),
    trackedUsers: trackedUsersList.map((row) => ({
      username: row.username,
      only_topics: row.only_topics,
      created_at: row.created_at.toISOString(),
    })),
    trackedPhrases: trackedPhrasesList.map((row) => ({
      id: row.id,
      phrase: row.phrase,
      created_at: row.created_at.toISOString(),
    })),
    advancedMatches: advancedMatchesList.map((match) => ({
      id: match.id,
      name: match.name,
      title_regex: match.title_regex,
      content_regex: match.content_regex,
      only_topics: match.only_topics,
      authors: match.authors.map((a) => a.author),
      boards: match.boards.map((b) => ({
        board_id: b.board_id,
        name: b.board?.name ?? null,
      })),
      topics: match.topics.map((t) => ({
        topic_id: t.topic_id,
        title: t.topic?.post?.title ?? null,
      })),
    })),
    ignoredUsers: ignoredUsersList.map((row) => row.username),
    ignoredTopics: ignoredTopicsList.map((row) => ({
      topic_id: row.topic_id,
      post_id: row.post_id,
      title: row.post?.title ?? null,
    })),
    ignoredBoards: ignoredBoardsList.map((row) => ({
      board_id: row.board_id,
      board_name: row.board?.name ?? null,
    })),
    telegramTopics: telegramTopicRows,
    activity,
    recentNotifications: recentNotifications.items,
  };
}
