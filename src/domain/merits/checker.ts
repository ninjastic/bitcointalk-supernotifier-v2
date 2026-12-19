import { findOneNotification, NotificationType } from '##/domain/notifications/notifications';
import { getUsersWithMerits } from '##/domain/users/users';
import { cache } from '##/platform/cache/cache';
import { commitNotifications, type PendingNotification } from '##/domain/notifications/outbox';
import { getLatestUncheckedMerits } from './merits';

export async function checkMerits(): Promise<void> {
  const meritsList = await getLatestUncheckedMerits();
  if (!meritsList.length) return;
  const jobs: PendingNotification[] = [];
  const usersList = await getUsersWithMerits();

  for (const merit of meritsList) {
    const receiverUsers = usersList.filter((user) => user.user_id === merit.receiver_uid);

    if (!receiverUsers.length) {
      continue;
    }

    for (const receiverUser of receiverUsers) {
      const meritUserKey = `merit-${receiverUser.telegram_id}-${merit.id}`;

      const isAlreadyNotified =
        merit.notified_to.includes(receiverUser.telegram_id) ||
        Boolean(
          await findOneNotification({
            telegram_id: receiverUser.telegram_id,
            type: NotificationType.MERIT,
            metadata: {
              post_id: merit.post_id,
              merit_id: merit.id,
            },
          }),
        );

      if (isAlreadyNotified) {
        continue;
      }

      const scrapedPostTitle = await cache.recover<string>(`meritScrapedPostTitle:${merit.id}`);
      jobs.push({
        job_id: meritUserKey,
        recipe: 'sendMeritNotification',
        payload: {
          merit,
          scrapedPostTitle,
          user: receiverUser,
        },
      });
    }
  }

  await commitNotifications(jobs, { meritIds: meritsList.map((merit) => merit.id) });
}
