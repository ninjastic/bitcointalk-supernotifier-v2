import type { User } from '##/platform/db/types';

import {
  findExistingNotificationKeys,
  notificationDedupeKey,
} from '##/domain/notifications/notifications';
import { commitNotifications, type PendingNotification } from '##/domain/notifications/outbox';
import { getUsersWithMerits } from '##/domain/users/users';
import { cache } from '##/platform/cache/cache';

import { getLatestUncheckedMerits } from './merits';

export async function checkMerits(): Promise<void> {
  const meritsList = await getLatestUncheckedMerits();
  if (!meritsList.length) return;

  const usersList = await getUsersWithMerits();
  const usersByUid = new Map<number, User[]>();
  for (const user of usersList) {
    if (user.user_id === null) continue;
    const current = usersByUid.get(user.user_id) ?? [];
    current.push(user);
    usersByUid.set(user.user_id, current);
  }

  const candidates = meritsList.flatMap((merit) => {
    const receiverUsers = usersByUid.get(merit.receiver_uid) ?? [];
    return receiverUsers.map((receiverUser) => ({
      merit,
      receiverUser,
      dedupeKey: notificationDedupeKey.merit(receiverUser.telegram_id, merit.id),
    }));
  });

  const existing = await findExistingNotificationKeys(
    candidates.map((candidate) => candidate.dedupeKey),
  );
  const pending = candidates.filter((candidate) => !existing.has(candidate.dedupeKey));

  const titleByMeritId = new Map<string, string | null>();
  const uniqueMeritIds = Array.from(new Set(pending.map((candidate) => candidate.merit.id)));
  if (uniqueMeritIds.length) {
    const titles = await cache.recoverMany<string>(
      uniqueMeritIds.map((id) => `meritScrapedPostTitle:${id}`),
    );
    for (let i = 0; i < uniqueMeritIds.length; i++) {
      titleByMeritId.set(uniqueMeritIds[i], titles[i]);
    }
  }

  const jobs: PendingNotification[] = pending.map(({ merit, receiverUser, dedupeKey }) => ({
    job_id: dedupeKey,
    recipe: 'sendMeritNotification',
    payload: {
      merit,
      scrapedPostTitle: titleByMeritId.get(merit.id) ?? null,
      user: receiverUser,
    },
  }));

  await commitNotifications(jobs, { meritIds: meritsList.map((merit) => merit.id) });
}
