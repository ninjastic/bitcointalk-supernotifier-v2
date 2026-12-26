import { desc, eq } from 'drizzle-orm';

import { notificationDedupeKey } from '##/domain/notifications/notifications';
import { db } from '##/platform/db/client';
import { merits } from '##/platform/db/schema';
import type { Merit, User } from '##/platform/db/types';

import {
  classifyDeliveryVerdict,
  type ExplainDeliveryEvidence,
  type ExplainUserCandidate,
  fetchDeliveryEvidence,
  resolveSingleUser,
} from './explain-shared';
import { type AdminLogEntry, readRecentLogs } from './logs';

const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

type MeritExplainVerdictStatus =
  | 'merit_missing'
  | 'user_missing'
  | 'ambiguous_user'
  | 'delivered'
  | 'unconfirmed_delivery'
  | 'failed'
  | 'queued'
  | 'would_notify_not_sent'
  | 'suppressed'
  | 'not_matched';

interface MeritEvaluationItem {
  merit: {
    id: string;
    amount: number;
    sender: string;
    sender_uid: number;
    receiver: string;
    receiver_uid: number;
    post_id: number;
    topic_id: number;
    date: string;
    created_at: string;
    checked: boolean;
    scrapeLagMs: number;
    exceeded24hWindowAtScrape: boolean;
  };
  status: MeritExplainVerdictStatus;
  reasons: string[];
  delivery: ExplainDeliveryEvidence;
}

interface ExplainMeritEvaluationInput {
  user: User;
  merits: Merit[];
  deliveriesByMeritId: Record<string, ExplainDeliveryEvidence>;
}

interface ExplainMeritEvaluationResult {
  verdict: {
    status: MeritExplainVerdictStatus;
    summary: string;
    likelyCauses: string[];
  };
  userState: {
    telegram_id: string;
    username: string | null;
    user_id: number | null;
    blocked: boolean;
    is_group: boolean;
    enable_merits: boolean;
  };
  items: MeritEvaluationItem[];
}

export interface ExplainMeritNotificationResponse {
  verdict: {
    status: MeritExplainVerdictStatus;
    summary: string;
    likelyCauses: string[];
  };
  candidates?: ExplainUserCandidate[];
  evaluation?: ExplainMeritEvaluationResult;
  logs: AdminLogEntry[];
}

export function evaluateMeritsForUser(
  input: ExplainMeritEvaluationInput,
): ExplainMeritEvaluationResult {
  const { user } = input;
  const userState = {
    telegram_id: user.telegram_id,
    username: user.username,
    user_id: user.user_id,
    blocked: user.blocked,
    is_group: user.is_group,
    enable_merits: user.enable_merits,
  };

  if (!input.merits.length) {
    return {
      verdict: {
        status: 'merit_missing',
        summary: 'No matching merit rows were found in PostgreSQL.',
        likelyCauses: [
          'The merit scraper may not have ingested this merit yet, or the post/merit ID is incorrect.',
        ],
      },
      userState,
      items: [],
    };
  }

  const items: MeritEvaluationItem[] = input.merits.map((merit) => {
    const dedupeKey = notificationDedupeKey.merit(user.telegram_id, merit.id);
    const delivery = input.deliveriesByMeritId[merit.id] ?? {
      dedupeKey,
      notification: null,
      outbox: null,
      bullmqJob: null,
    };

    const scrapeLagMs = merit.created_at.getTime() - merit.date.getTime();
    const exceeded24hWindowAtScrape = scrapeLagMs > TWENTY_FOUR_HOURS_MS;
    const reasons: string[] = [];

    let status: MeritExplainVerdictStatus;
    const deliveryVerdict = classifyDeliveryVerdict(delivery);
    if (deliveryVerdict) {
      status = deliveryVerdict.status;
      reasons.push(deliveryVerdict.summary);
      if (deliveryVerdict.status === 'unconfirmed_delivery') {
        reasons.push(...deliveryVerdict.reasons);
      }
    } else if (user.user_id === null || merit.receiver_uid !== user.user_id) {
      status = 'not_matched';
      reasons.push(
        user.user_id === null
          ? 'User has no forum user_id configured'
          : `Merit receiver_uid (${merit.receiver_uid}) does not match user user_id (${user.user_id})`,
      );
    } else if (merit.imported) {
      status = 'suppressed';
      reasons.push('Imported merits never trigger notifications.');
    } else if (user.blocked || user.is_group || !user.enable_merits) {
      status = 'suppressed';
      if (user.blocked) reasons.push('User is marked blocked');
      if (user.is_group) reasons.push('Groups are excluded from merit notifications');
      if (!user.enable_merits) reasons.push('enable_merits is disabled');
    } else {
      status = 'would_notify_not_sent';
      if (Date.now() >= +merit.date + TWENTY_FOUR_HOURS_MS)
        reasons.push('Merit alerts expire 24 hours after the transaction.');
      if (!merit.checked) {
        reasons.push('Merit has checked=false (not yet processed by checkMerits).');
      }
      if (exceeded24hWindowAtScrape) {
        reasons.push(
          `Merit scrape lag was ${Math.round(scrapeLagMs / 3600000)}h (>24h checker window in getLatestUncheckedMerits).`,
        );
      }
      if (!reasons.length) {
        reasons.push(
          'User may have enabled merits or unblocked the bot after this merit was checked, or BullMQ retention expired.',
        );
      }
    }

    return {
      merit: {
        id: merit.id,
        amount: merit.amount,
        sender: merit.sender,
        sender_uid: merit.sender_uid,
        receiver: merit.receiver,
        receiver_uid: merit.receiver_uid,
        post_id: merit.post_id,
        topic_id: merit.topic_id,
        date: merit.date.toISOString(),
        created_at: merit.created_at.toISOString(),
        checked: merit.checked,
        scrapeLagMs,
        exceeded24hWindowAtScrape,
      },
      status,
      reasons,
      delivery,
    };
  });

  const precedence: MeritExplainVerdictStatus[] = [
    'unconfirmed_delivery',
    'failed',
    'would_notify_not_sent',
    'queued',
    'suppressed',
    'delivered',
    'not_matched',
    'merit_missing',
  ];
  const primary =
    precedence
      .map((st) => items.find((item) => item.status === st))
      .find((item): item is MeritEvaluationItem => Boolean(item)) ?? items[0];

  return {
    verdict: {
      status: primary.status,
      summary: `${items.length} merit(s) evaluated — primary status: "${primary.status}".`,
      likelyCauses: primary.reasons,
    },
    userState,
    items,
  };
}

export async function explainMeritNotification(params: {
  postId?: number;
  meritId?: string;
  userQuery: string;
  logsDir?: string;
}): Promise<ExplainMeritNotificationResponse> {
  const resolved = await resolveSingleUser(params.userQuery);
  if ('verdict' in resolved) {
    return {
      verdict: resolved.verdict,
      ...(resolved.candidates ? { candidates: resolved.candidates } : {}),
      logs: [],
    };
  }

  const { user } = resolved;
  const meritRows = params.meritId
    ? await db.select().from(merits).where(eq(merits.id, params.meritId)).limit(10)
    : params.postId !== undefined
      ? await db
          .select()
          .from(merits)
          .where(eq(merits.post_id, params.postId))
          .orderBy(desc(merits.date))
          .limit(50)
      : [];

  const deliveriesByMeritId: Record<string, ExplainDeliveryEvidence> = {};
  await Promise.all(
    meritRows.map(async (merit) => {
      deliveriesByMeritId[merit.id] = await fetchDeliveryEvidence({
        dedupeKey: notificationDedupeKey.merit(user.telegram_id, merit.id),
        telegramId: user.telegram_id,
        metadataField: 'merit_id',
        metadataValue: merit.id,
      });
    }),
  );

  const evaluation = evaluateMeritsForUser({
    user,
    merits: meritRows,
    deliveriesByMeritId,
  });

  const queryTerm = params.postId !== undefined ? String(params.postId) : (params.meritId ?? '');
  const logs = queryTerm
    ? readRecentLogs({
        logsDir: params.logsDir,
        services: ['telegram', 'checker'],
        query: queryTerm,
        limit: 50,
      }).entries.slice(-25)
    : [];

  return {
    verdict: evaluation.verdict,
    evaluation,
    logs,
  };
}
