import { and, eq, isNotNull, sql } from 'drizzle-orm';

import { notificationDedupeKey, NotificationType } from '##/domain/notifications/notifications';
import {
  getResultMetadata,
  notificationTypePriority,
  runPostCheckers,
} from '##/domain/posts/checkers/checker';
import { db } from '##/platform/db/client';
import {
  notifications,
  posts,
  postsVersions,
  telegramOutbox,
  topics,
  users,
} from '##/platform/db/schema';

import { findTelegramQueueJobsForPost } from './queues';

type SimulatedRecipientStatus = 'delivered' | 'in_flight' | 'failed' | 'missed' | 'extra_delivered';

interface ExpectedRecipientMatch {
  telegram_id: string;
  username: string | null;
  winningType: NotificationType;
  alsoMatchedTypes: NotificationType[];
}

interface DeliveredRecipientRecord {
  telegram_id: string;
  username: string | null;
  type: string;
  created_at: string;
}

interface SimulatedBullmqJobInfo {
  state: string;
  failedReason: string | null;
}

interface SimulatedRecipientRow {
  telegram_id: string;
  username: string | null;
  status: SimulatedRecipientStatus;
  expectedType: NotificationType | null;
  alsoMatchedTypes: NotificationType[];
  deliveredType: string | null;
  deliveredAt: string | null;
  queueState: string | null;
  failedReason: string | null;
}

interface SimulationSummary {
  expected: number;
  delivered: number;
  inFlight: number;
  failed: number;
  missed: number;
  extraDelivered: number;
}

export interface PostSimulationResult {
  postFound: boolean;
  postId: number;
  isTopicOp: boolean;
  durationMs: number;
  summary: SimulationSummary;
  recipients: SimulatedRecipientRow[];
}

const STATUS_SORT_ORDER: Record<SimulatedRecipientStatus, number> = {
  missed: 0,
  failed: 1,
  in_flight: 2,
  delivered: 3,
  extra_delivered: 4,
};

export function classifySimulatedRecipients(input: {
  postId: number;
  expected: ExpectedRecipientMatch[];
  delivered: DeliveredRecipientRecord[];
  outboxJobIds: Set<string>;
  bullmqJobsByJobId: Map<string, SimulatedBullmqJobInfo>;
}): { summary: SimulationSummary; recipients: SimulatedRecipientRow[] } {
  const deliveredByTelegramId = new Map<string, DeliveredRecipientRecord>();
  for (const row of input.delivered) {
    if (!deliveredByTelegramId.has(row.telegram_id)) {
      deliveredByTelegramId.set(row.telegram_id, row);
    }
  }

  const expectedIds = new Set<string>();
  const recipients: SimulatedRecipientRow[] = [];

  for (const exp of input.expected) {
    expectedIds.add(exp.telegram_id);
    const jobId = notificationDedupeKey.post(exp.telegram_id, input.postId);
    const delivered = deliveredByTelegramId.get(exp.telegram_id);
    const inOutbox = input.outboxJobIds.has(jobId);
    const job = input.bullmqJobsByJobId.get(jobId);

    let status: SimulatedRecipientStatus;
    let queueState: string | null = null;
    let failedReason: string | null = null;

    if (delivered) {
      status = 'delivered';
    } else if (job?.state === 'failed') {
      status = 'failed';
      queueState = 'failed';
      failedReason = job.failedReason;
    } else if (inOutbox) {
      status = 'in_flight';
      queueState = 'outbox';
    } else if (job && ['waiting', 'active', 'delayed'].includes(job.state)) {
      status = 'in_flight';
      queueState = job.state;
    } else {
      status = 'missed';
    }

    recipients.push({
      telegram_id: exp.telegram_id,
      username: exp.username ?? delivered?.username ?? null,
      status,
      expectedType: exp.winningType,
      alsoMatchedTypes: exp.alsoMatchedTypes,
      deliveredType: delivered?.type ?? null,
      deliveredAt: delivered?.created_at ?? null,
      queueState,
      failedReason,
    });
  }

  for (const delivered of deliveredByTelegramId.values()) {
    if (expectedIds.has(delivered.telegram_id)) continue;
    recipients.push({
      telegram_id: delivered.telegram_id,
      username: delivered.username,
      status: 'extra_delivered',
      expectedType: null,
      alsoMatchedTypes: [],
      deliveredType: delivered.type,
      deliveredAt: delivered.created_at,
      queueState: null,
      failedReason: null,
    });
  }

  recipients.sort((a, b) => {
    const orderDiff = STATUS_SORT_ORDER[a.status] - STATUS_SORT_ORDER[b.status];
    if (orderDiff !== 0) return orderDiff;
    return (a.username ?? a.telegram_id).localeCompare(b.username ?? b.telegram_id);
  });

  const summary: SimulationSummary = {
    expected: input.expected.length,
    delivered: 0,
    inFlight: 0,
    failed: 0,
    missed: 0,
    extraDelivered: 0,
  };
  for (const row of recipients) {
    if (row.status === 'delivered') summary.delivered += 1;
    else if (row.status === 'in_flight') summary.inFlight += 1;
    else if (row.status === 'failed') summary.failed += 1;
    else if (row.status === 'missed') summary.missed += 1;
    else if (row.status === 'extra_delivered') summary.extraDelivered += 1;
  }

  return { summary, recipients };
}

export async function simulatePostRecipients(postId: number): Promise<PostSimulationResult> {
  const startedAt = performance.now();
  const postRows = await db.select().from(posts).where(eq(posts.post_id, postId)).limit(1);
  const post = postRows[0];

  if (!post) {
    return {
      postFound: false,
      postId,
      isTopicOp: false,
      durationMs: Math.round(performance.now() - startedAt),
      summary: {
        expected: 0,
        delivered: 0,
        inFlight: 0,
        failed: 0,
        missed: 0,
        extraDelivered: 0,
      },
      recipients: [],
    };
  }

  const [topicRows, versionRows, deliveredRows, outboxRows] = await Promise.all([
    db.select().from(topics).where(eq(topics.topic_id, post.topic_id)).limit(1),
    db
      .select()
      .from(postsVersions)
      .where(
        and(
          eq(postsVersions.post_id, postId),
          eq(postsVersions.deleted, false),
          isNotNull(postsVersions.new_content),
        ),
      ),
    db
      .select({
        telegram_id: notifications.telegram_id,
        username: users.username,
        type: notifications.type,
        created_at: notifications.created_at,
      })
      .from(notifications)
      .leftJoin(users, eq(notifications.telegram_id, users.telegram_id))
      .where(sql`(${notifications.metadata}->>'post_id') = ${String(postId)}`),
    db
      .select({ job_id: telegramOutbox.job_id })
      .from(telegramOutbox)
      .where(sql`${telegramOutbox.job_id} LIKE ${'%-' + postId}`),
  ]);

  const topic = topicRows[0] ?? null;
  const isTopicOp = Boolean(topic && topic.post_id === post.post_id);
  const topicWithPost = topic && isTopicOp ? [{ ...topic, post }] : [];

  const results = await runPostCheckers({
    posts: [post],
    topics: topicWithPost,
    versions: versionRows.map((v) => ({ ...v, post })),
    logErrors: false,
  });

  const hitsByTelegramId = new Map<
    string,
    { username: string | null; types: Set<NotificationType> }
  >();
  for (const item of results) {
    const { user } = getResultMetadata(item.result);
    if (!user?.telegram_id) continue;
    const entry = hitsByTelegramId.get(user.telegram_id) ?? {
      username: user.username,
      types: new Set<NotificationType>(),
    };
    entry.types.add(item.result.type);
    hitsByTelegramId.set(user.telegram_id, entry);
  }

  const expected: ExpectedRecipientMatch[] = Array.from(hitsByTelegramId.entries()).map(
    ([telegram_id, info]) => {
      const sortedTypes = Array.from(info.types).toSorted(
        (a, b) => notificationTypePriority[a] - notificationTypePriority[b],
      );
      return {
        telegram_id,
        username: info.username,
        winningType: sortedTypes[0],
        alsoMatchedTypes: sortedTypes.slice(1),
      };
    },
  );

  const postJobs = await findTelegramQueueJobsForPost(postId);
  const suffix = `-${postId}`;
  const bullmqJobsByJobId = new Map<string, SimulatedBullmqJobInfo>();
  for (const job of postJobs) {
    if (job.id && job.id.endsWith(suffix)) {
      bullmqJobsByJobId.set(job.id, {
        state: job.state,
        failedReason: job.failedReason,
      });
    }
  }

  const { summary, recipients } = classifySimulatedRecipients({
    postId,
    expected,
    delivered: deliveredRows.map((row) => ({
      telegram_id: row.telegram_id,
      username: row.username ?? null,
      type: row.type,
      created_at: row.created_at.toISOString(),
    })),
    outboxJobIds: new Set(outboxRows.map((row) => row.job_id)),
    bullmqJobsByJobId,
  });

  return {
    postFound: true,
    postId,
    isTopicOp,
    durationMs: Math.round(performance.now() - startedAt),
    summary,
    recipients,
  };
}
