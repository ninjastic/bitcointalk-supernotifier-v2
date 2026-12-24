import { and, eq, or, sql } from 'drizzle-orm';

import { db } from '##/platform/db/client';
import { notifications, telegramOutbox, users } from '##/platform/db/schema';
import type { User } from '##/platform/db/types';
import { getTelegramQueue } from '##/platform/queues/telegram';

import { isSendingProgress } from './queues';

export interface ExplainDeliveryEvidence {
  dedupeKey: string;
  notification: {
    id: string;
    type: string;
    dedupe_key: string | null;
    metadata: Record<string, unknown>;
    created_at: string;
  } | null;
  outbox: {
    job_id: string;
    recipe: string;
    created_at: string;
  } | null;
  bullmqJob: {
    id: string;
    name: string;
    state: string;
    attemptsMade: number;
    maxAttempts: number;
    progress: unknown;
    failedReason: string | null;
    stacktrace: string[];
    timestamp: number;
    processedOn: number | null;
    finishedOn: number | null;
  } | null;
}

export interface ExplainUserCandidate {
  telegram_id: string;
  username: string | null;
  user_id: number | null;
  is_group: boolean;
  blocked: boolean;
}

type ResolveSingleUserResult =
  | { ok: true; user: User }
  | {
      ok: false;
      verdict: {
        status: 'user_missing' | 'ambiguous_user';
        summary: string;
        likelyCauses: string[];
      };
      candidates?: ExplainUserCandidate[];
    };

async function resolveUserCandidates(rawQuery: string): Promise<User[]> {
  const query = rawQuery.trim();
  if (!query) return [];

  if (query.toLowerCase().startsWith('uid:')) {
    const uid = Number(query.slice(4).trim());
    if (Number.isInteger(uid) && uid > 0 && uid <= 2147483647) {
      return db.select().from(users).where(eq(users.user_id, uid));
    }
    return [];
  }

  if (/^-?\d+$/.test(query)) {
    const byTelegramId = await db.select().from(users).where(eq(users.telegram_id, query));
    if (byTelegramId.length) return byTelegramId;

    const num = Number(query);
    if (Number.isInteger(num) && num > 0 && num <= 2147483647) {
      return db.select().from(users).where(eq(users.user_id, num));
    }
    return [];
  }

  const lower = query.toLowerCase();
  const byUsername = await db
    .select()
    .from(users)
    .where(eq(sql`lower(${users.username})`, lower));
  if (byUsername.length) return byUsername;

  return db
    .select()
    .from(users)
    .where(
      sql`EXISTS (SELECT 1 FROM unnest(${users.alternative_usernames}) alt WHERE lower(alt) = ${lower})`,
    );
}

export async function resolveSingleUser(rawQuery: string): Promise<ResolveSingleUserResult> {
  const candidates = await resolveUserCandidates(rawQuery);
  if (candidates.length === 0) {
    return {
      ok: false,
      verdict: {
        status: 'user_missing',
        summary: `No user matched "${rawQuery}".`,
        likelyCauses: ['Try exact telegram_id, forum username, alias, or uid:<forum_uid>.'],
      },
    };
  }

  if (candidates.length > 1) {
    return {
      ok: false,
      verdict: {
        status: 'ambiguous_user',
        summary: `Multiple users matched "${rawQuery}". Select a specific telegram_id.`,
        likelyCauses: ['More than one chat or account shares this username or alias.'],
      },
      candidates: candidates.map((u) => ({
        telegram_id: u.telegram_id,
        username: u.username,
        user_id: u.user_id,
        is_group: u.is_group,
        blocked: u.blocked,
      })),
    };
  }

  return { ok: true, user: candidates[0] };
}

export async function fetchDeliveryEvidence(params: {
  dedupeKey: string;
  telegramId: string;
  metadataField: 'post_id' | 'merit_id';
  metadataValue: string;
}): Promise<ExplainDeliveryEvidence> {
  const { dedupeKey, telegramId, metadataField, metadataValue } = params;
  const metadataPredicate =
    metadataField === 'post_id'
      ? sql`(${notifications.metadata}->>'post_id') = ${metadataValue}`
      : sql`(${notifications.metadata}->>'merit_id') = ${metadataValue}`;

  const [notifRows, outboxRows, bullmqJobInstance] = await Promise.all([
    db
      .select()
      .from(notifications)
      .where(
        or(
          eq(notifications.dedupe_key, dedupeKey),
          and(eq(notifications.telegram_id, telegramId), metadataPredicate),
        ),
      )
      .limit(1),
    db.select().from(telegramOutbox).where(eq(telegramOutbox.job_id, dedupeKey)).limit(1),
    getTelegramQueue().getJob(dedupeKey),
  ]);

  const notifRow = notifRows[0] ?? null;
  const outboxRow = outboxRows[0] ?? null;
  const bullmqState = bullmqJobInstance ? await bullmqJobInstance.getState() : null;

  return {
    dedupeKey,
    notification: notifRow
      ? {
          id: notifRow.id,
          type: notifRow.type,
          dedupe_key: notifRow.dedupe_key,
          metadata: notifRow.metadata,
          created_at: notifRow.created_at.toISOString(),
        }
      : null,
    outbox: outboxRow
      ? {
          job_id: outboxRow.job_id,
          recipe: outboxRow.recipe,
          created_at: outboxRow.created_at.toISOString(),
        }
      : null,
    bullmqJob:
      bullmqJobInstance && bullmqState
        ? {
            id: String(bullmqJobInstance.id ?? dedupeKey),
            name: bullmqJobInstance.name,
            state: bullmqState,
            attemptsMade: bullmqJobInstance.attemptsMade ?? 0,
            maxAttempts: bullmqJobInstance.opts?.attempts ?? 1,
            progress: bullmqJobInstance.progress ?? 0,
            failedReason: bullmqJobInstance.failedReason ?? null,
            stacktrace: Array.isArray(bullmqJobInstance.stacktrace)
              ? bullmqJobInstance.stacktrace
              : [],
            timestamp: bullmqJobInstance.timestamp ?? 0,
            processedOn: bullmqJobInstance.processedOn ?? null,
            finishedOn: bullmqJobInstance.finishedOn ?? null,
          }
        : null,
  };
}

export function classifyDeliveryVerdict(delivery: ExplainDeliveryEvidence): {
  status: 'delivered' | 'unconfirmed_delivery' | 'failed' | 'queued';
  summary: string;
  reasons: string[];
} | null {
  if (delivery.notification) {
    return {
      status: 'delivered',
      summary: `Delivered as "${delivery.notification.type}" at ${delivery.notification.created_at}.`,
      reasons: [],
    };
  }

  if (
    delivery.bullmqJob &&
    isSendingProgress(delivery.bullmqJob.progress) &&
    (delivery.bullmqJob.state === 'failed' || delivery.bullmqJob.state === 'delayed')
  ) {
    return {
      status: 'unconfirmed_delivery',
      summary: `BullMQ job is ${delivery.bullmqJob.state} with progress "sending" (unconfirmed Telegram delivery). Verify chat before resending.`,
      reasons: delivery.bullmqJob.failedReason ? [delivery.bullmqJob.failedReason] : [],
    };
  }

  if (delivery.bullmqJob && delivery.bullmqJob.state === 'failed') {
    return {
      status: 'failed',
      summary: `Delivery job failed: ${delivery.bullmqJob.failedReason ?? 'unknown error'}`,
      reasons: delivery.bullmqJob.failedReason ? [delivery.bullmqJob.failedReason] : [],
    };
  }

  if (
    delivery.outbox ||
    (delivery.bullmqJob && ['waiting', 'active', 'delayed'].includes(delivery.bullmqJob.state))
  ) {
    return {
      status: 'queued',
      summary: delivery.outbox
        ? `Pending in telegram_outbox (recipe: ${delivery.outbox.recipe}).`
        : `Queued in BullMQ TelegramQueue (state: ${delivery.bullmqJob!.state}).`,
      reasons: [],
    };
  }

  return null;
}
