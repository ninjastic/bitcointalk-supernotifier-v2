import { retentionLive } from '##/domain/posts/retention';
import { and, asc, count, desc, eq, gt, gte, ilike, inArray, lte, or, sql } from 'drizzle-orm';

import { getBoardsByIdMap } from '##/domain/posts/boards';
import { db } from '##/platform/db/client';
import {
  merits,
  notificationTypeEnum,
  notifications,
  posts,
  postsVersions,
  postMentionInputs,
  telegramOutbox,
  topics,
  users,
} from '##/platform/db/schema';
import { preparePostMentionContent } from '##/platform/forum/utils';

import { findTelegramQueueJobsForPost } from './queues';

type NotificationTypeValue = (typeof notificationTypeEnum.enumValues)[number];

interface ListAdminNotificationsParams {
  limit?: number;
  offset?: number;
  type?: NotificationTypeValue;
  types?: NotificationTypeValue[];
  postId?: number;
  user?: string;
  telegramId?: string;
  since?: Date;
  until?: Date;
  afterCursor?: string;
  afterId?: string;
}

export interface AdminNotificationItem {
  id: string;
  telegram_id: string;
  username: string | null;
  type: string;
  dedupe_key: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  created_at_cursor?: string;
  post_id: number | null;
  post: {
    post_id: number;
    topic_id: number;
    title: string;
    author: string;
    board_id: number | null;
    date: string;
    created_at: string;
  } | null;
  deliveryLatencyMs: number | null;
}

function extractPostId(metadata: Record<string, unknown>): number | null {
  const raw = metadata?.post_id;
  if (typeof raw === 'number' && Number.isInteger(raw)) return raw;
  if (typeof raw === 'string' && /^\d+$/.test(raw)) return Number(raw);
  return null;
}

export async function listAdminNotifications(params: ListAdminNotificationsParams = {}): Promise<{
  items: AdminNotificationItem[];
  hasMore: boolean;
  limit: number;
  offset: number;
}> {
  const limit = Math.max(1, Math.min(100, Math.floor(params.limit ?? 50)));
  const offset = Math.max(0, Math.floor(params.offset ?? 0));
  const isDelta = params.afterCursor !== undefined;

  const predicates = [];
  if (params.types?.length) predicates.push(inArray(notifications.type, params.types));
  if (params.type) {
    predicates.push(eq(notifications.type, params.type));
  }
  if (params.postId !== undefined && Number.isInteger(params.postId)) {
    predicates.push(sql`(${notifications.metadata}->>'post_id') = ${String(params.postId)}`);
  }
  if (params.telegramId !== undefined) {
    predicates.push(eq(notifications.telegram_id, params.telegramId));
  }
  if (params.user && params.user.trim()) {
    const query = params.user.trim();
    const pattern = `%${query}%`;
    if (/^-?\d+$/.test(query)) {
      predicates.push(or(eq(notifications.telegram_id, query), ilike(users.username, pattern)));
    } else {
      predicates.push(ilike(users.username, pattern));
    }
  }
  if (params.since) {
    predicates.push(gte(notifications.created_at, params.since));
  }
  if (params.until) {
    predicates.push(lte(notifications.created_at, params.until));
  }
  if (isDelta && params.afterCursor) {
    const cursorTs = sql`${params.afterCursor}::timestamp`;
    if (params.afterId) {
      predicates.push(
        and(
          gte(notifications.created_at, cursorTs),
          or(gt(notifications.created_at, cursorTs), gt(notifications.id, params.afterId)),
        ),
      );
    } else {
      predicates.push(gt(notifications.created_at, cursorTs));
    }
  }

  const meritId = sql`(${notifications.metadata}->>'merit_id')`;
  const base = db
    .select({
      id: notifications.id,
      telegram_id: notifications.telegram_id,
      type: notifications.type,
      dedupe_key: notifications.dedupe_key,
      metadata: notifications.metadata,
      created_at: notifications.created_at,
      created_at_cursor: sql<string>`to_char(${notifications.created_at}, 'YYYY-MM-DD"T"HH24:MI:SS.US')`,
      username: users.username,
      meritDate: merits.date,
    })
    .from(notifications)
    .leftJoin(users, eq(notifications.telegram_id, users.telegram_id))
    .leftJoin(
      merits,
      and(
        eq(notifications.type, 'merit'),
        // Guard the UUID cast so malformed metadata cannot break the log.
        sql`${merits.id} = CASE WHEN ${meritId} ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
          THEN ${meritId}::uuid END`,
      ),
    )
    .orderBy(
      isDelta ? asc(notifications.created_at) : desc(notifications.created_at),
      isDelta ? asc(notifications.id) : desc(notifications.id),
    )
    .limit(limit + 1)
    .offset(isDelta ? 0 : offset);

  const rows = predicates.length ? await base.where(and(...predicates)) : await base;
  const hasMore = rows.length > limit;
  const sliced = hasMore ? rows.slice(0, limit) : rows;

  const postIds = Array.from(
    new Set(
      sliced.map((row) => extractPostId(row.metadata)).filter((id): id is number => id !== null),
    ),
  );

  const postsById = new Map<
    number,
    {
      post_id: number;
      topic_id: number;
      title: string;
      author: string;
      board_id: number | null;
      date: Date;
      created_at: Date;
    }
  >();
  if (postIds.length) {
    const postRows = await db
      .select({
        post_id: posts.post_id,
        topic_id: posts.topic_id,
        title: posts.title,
        author: posts.author,
        board_id: posts.board_id,
        date: posts.date,
        created_at: posts.created_at,
      })
      .from(posts)
      .where(inArray(posts.post_id, postIds));
    for (const post of postRows) {
      postsById.set(post.post_id, post);
    }
  }

  const items: AdminNotificationItem[] = sliced.map((row) => {
    const postId = extractPostId(row.metadata);
    const post = postId !== null ? (postsById.get(postId) ?? null) : null;
    const eventDate = row.type === 'merit' ? row.meritDate : post?.date;
    return {
      id: row.id,
      telegram_id: row.telegram_id,
      username: row.username ?? null,
      type: row.type,
      dedupe_key: row.dedupe_key,
      metadata: row.metadata,
      created_at: row.created_at.toISOString(),
      created_at_cursor: row.created_at_cursor,
      post_id: postId,
      post: post
        ? {
            post_id: post.post_id,
            topic_id: post.topic_id,
            title: post.title,
            author: post.author,
            board_id: post.board_id,
            date: post.date.toISOString(),
            created_at: post.created_at.toISOString(),
          }
        : null,
      deliveryLatencyMs: eventDate
        ? Math.max(0, row.created_at.getTime() - eventDate.getTime())
        : null,
    };
  });

  return { items, hasMore, limit, offset: isDelta ? 0 : offset };
}

export async function listRecentPosts(options: { limit?: number; query?: string } = {}) {
  const limit = Math.max(1, Math.min(100, Math.floor(options.limit ?? 30)));
  const queryText = (options.query ?? '').trim();

  const predicates = [];
  if (queryText) {
    if (/^\d+$/.test(queryText)) {
      const id = Number(queryText);
      if (Number.isInteger(id) && id > 0 && id <= 2147483647) {
        predicates.push(or(eq(posts.post_id, id), eq(posts.topic_id, id)));
      }
    } else {
      const pattern = `%${queryText}%`;
      predicates.push(
        or(eq(sql`lower(${posts.author})`, queryText.toLowerCase()), ilike(posts.title, pattern)),
      );
    }
  }

  const base = db
    .select({
      post_id: posts.post_id,
      topic_id: posts.topic_id,
      board_id: posts.board_id,
      title: posts.title,
      author: posts.author,
      author_uid: posts.author_uid,
      date: posts.date,
      created_at: posts.created_at,
      checked: posts.checked,
      archive: posts.archive,
    })
    .from(posts)
    .orderBy(desc(posts.date))
    .limit(limit);

  const [postRows, boardsById] = await Promise.all([
    predicates.length ? base.where(and(...predicates)) : base,
    getBoardsByIdMap(),
  ]);

  const countsByPostId = new Map<number, number>();
  if (postRows.length) {
    const postIdStrings = postRows.map((row) => String(row.post_id));
    const countRows = await db
      .select({
        postId: sql<string>`${notifications.metadata}->>'post_id'`,
        total: sql<number>`count(*)::int`,
      })
      .from(notifications)
      .where(
        and(
          sql`${notifications.metadata} ? 'post_id'`,
          inArray(sql`${notifications.metadata}->>'post_id'`, postIdStrings),
        ),
      )
      .groupBy(sql`${notifications.metadata}->>'post_id'`);

    for (const row of countRows) {
      const id = Number(row.postId);
      if (Number.isInteger(id)) countsByPostId.set(id, row.total);
    }
  }

  return postRows.map((row) => ({
    post_id: row.post_id,
    topic_id: row.topic_id,
    board_id: row.board_id,
    board_name: row.board_id !== null ? (boardsById.get(row.board_id)?.name ?? null) : null,
    title: row.title,
    author: row.author,
    author_uid: row.author_uid,
    date: row.date.toISOString(),
    created_at: row.created_at.toISOString(),
    scrapeLagMs: row.created_at.getTime() - row.date.getTime(),
    checked: row.checked,
    archive: Boolean(row.archive),
    notificationsCount: countsByPostId.get(row.post_id) ?? 0,
  }));
}

// Expanding a receipt should not scan the queues or fetch every recipient of the post.
export async function getNotificationPreview(postId: number, meritId?: string) {
  const [[post], [merit]] = await Promise.all([
    db.select({ content: posts.content }).from(posts).where(eq(posts.post_id, postId)).limit(1),
    meritId
      ? db
          .select({ amount: merits.amount, sender: merits.sender, receiver: merits.receiver })
          .from(merits)
          .where(and(eq(merits.post_id, postId), eq(merits.id, meritId)))
          .limit(1)
      : [],
  ]);
  const text = post
    ? preparePostMentionContent(post.content).contentWithoutQuoteHeaders.trim()
    : null;
  return {
    text: text && text.length > 600 ? text.slice(0, 600) + '…' : text,
    merit: merit ?? null,
  };
}

export async function getAdminPostInspection(postId: number) {
  const [postRows, boardsById, versionsCountRows, notifiedRows, outboxRows, meritRows] =
    await Promise.all([
      db.select().from(posts).where(eq(posts.post_id, postId)).limit(1),
      getBoardsByIdMap(),
      retentionLive()
        ? db
            .select({ total: count() })
            .from(postMentionInputs)
            .where(
              and(
                eq(postMentionInputs.post_id, postId),
                eq(postMentionInputs.telegram_pending, true),
              ),
            )
        : db
            .select({ total: count() })
            .from(postsVersions)
            .where(eq(postsVersions.post_id, postId)),
      db
        .select({
          id: notifications.id,
          telegram_id: notifications.telegram_id,
          type: notifications.type,
          dedupe_key: notifications.dedupe_key,
          metadata: notifications.metadata,
          created_at: notifications.created_at,
          username: users.username,
        })
        .from(notifications)
        .leftJoin(users, eq(notifications.telegram_id, users.telegram_id))
        .where(sql`(${notifications.metadata}->>'post_id') = ${String(postId)}`)
        .orderBy(asc(notifications.created_at), asc(notifications.id)),
      db
        .select()
        .from(telegramOutbox)
        .where(sql`${telegramOutbox.job_id} LIKE ${'%-' + postId}`)
        .orderBy(asc(telegramOutbox.created_at)),
      db.select().from(merits).where(eq(merits.post_id, postId)).orderBy(desc(merits.date)),
    ]);

  const post = postRows[0] ?? null;
  const topicRows = post
    ? await db
        .select({ post_id: topics.post_id })
        .from(topics)
        .where(eq(topics.topic_id, post.topic_id))
        .limit(1)
    : [];
  const isTopicOp = Boolean(post && topicRows[0]?.post_id === post.post_id);
  const versionsCount = Number(versionsCountRows[0]?.total ?? 0);

  const bullmqJobs = await findTelegramQueueJobsForPost(postId);

  let postContentText = '';
  let quoteHeaders = { all: '', direct: '' };
  let rawHtmlPreview = '';
  if (post) {
    const prepared = preparePostMentionContent(post.content);
    const cleaned = prepared.contentWithoutQuoteHeaders.replace(/\n{3,}/g, '\n\n').trim();
    postContentText = cleaned.length > 2000 ? `${cleaned.slice(0, 2000)}...[truncated]` : cleaned;
    quoteHeaders = {
      all: prepared.quoteHeaderText.trim(),
      direct: prepared.directQuoteHeaderText.trim(),
    };
    rawHtmlPreview =
      post.content.length > 4000 ? `${post.content.slice(0, 4000)}...[truncated]` : post.content;
  }

  const notifiedMeritIds = new Set<string>();
  for (const row of notifiedRows) {
    if (row.type === 'merit' && typeof row.metadata?.merit_id === 'string') {
      notifiedMeritIds.add(row.metadata.merit_id);
    }
  }

  return {
    post: post
      ? {
          post_id: post.post_id,
          topic_id: post.topic_id,
          board_id: post.board_id,
          board_name: post.board_id !== null ? (boardsById.get(post.board_id)?.name ?? null) : null,
          title: post.title,
          author: post.author,
          author_uid: post.author_uid,
          date: post.date.toISOString(),
          created_at: post.created_at.toISOString(),
          scrapeLagMs: post.created_at.getTime() - post.date.getTime(),
          checked: post.checked,
          archive: Boolean(post.archive),
          isTopicOp,
          versionsCount,
          postContentText,
          quoteHeaders,
          rawHtmlPreview,
          contentHtmlLength: post.content.length,
        }
      : null,
    merits: meritRows.map((m) => ({
      id: m.id,
      amount: m.amount,
      sender: m.sender,
      sender_uid: m.sender_uid,
      receiver: m.receiver,
      receiver_uid: m.receiver_uid,
      date: m.date.toISOString(),
      checked: m.checked,
      created_at: m.created_at.toISOString(),
      notified: notifiedMeritIds.has(m.id),
    })),
    notifiedUsers: notifiedRows.map((row) => ({
      id: row.id,
      telegram_id: row.telegram_id,
      username: row.username ?? null,
      type: row.type,
      dedupe_key: row.dedupe_key,
      metadata: row.metadata,
      created_at: row.created_at.toISOString(),
    })),
    outbox: outboxRows.map((row) => ({
      job_id: row.job_id,
      recipe: row.recipe,
      created_at: row.created_at.toISOString(),
      ageMs: Math.max(0, Date.now() - row.created_at.getTime()),
    })),
    bullmqJobs,
  };
}
