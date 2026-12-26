import { fresh } from '##/domain/notifications/freshness';
import { findOnePostByPostId } from '##/domain/posts/posts';
import {
  cancelScheduledPostRescrapes,
  findDeletedPostVersion,
  markTopicPostsDeleted,
  savePostVersion,
} from '##/domain/posts/versions';
import { getUsersWithModlogs } from '##/domain/users/users';
import { confirmDeletion, retentionLive } from '##/domain/posts/retention';
import { subDays } from 'date-fns';
import { notificationDedupeKey } from '##/domain/notifications/notifications';
import { commitNotifications, type PendingNotification } from '##/domain/notifications/outbox';
import { and, asc, eq, gt } from 'drizzle-orm';
import { db } from '##/platform/db/client';
import { posts } from '##/platform/db/schema';
import logger from '##/platform/logger';

import { findUncheckedModLogs, setModLogChecked } from './modlog';

async function markPostAsDeleted(postId: number): Promise<void> {
  const deletedExists = await findDeletedPostVersion(postId);

  if (!deletedExists) {
    await savePostVersion({
      post_id: postId,
      deleted: true,
    });
  }
}

export async function checkModLogs(): Promise<void> {
  const removedTopicModlogs = await findUncheckedModLogs(
    'remove_topic',
    retentionLive() ? false : 60,
  );
  const usersList = await getUsersWithModlogs();

  for (const removedTopicModlog of removedTopicModlogs) {
    await db.transaction(async (tx) => {
      const topicId = removedTopicModlog.topic_id;
      const deleted =
        retentionLive() && topicId
          ? new Set(
              await confirmDeletion(
                eq(posts.topic_id, topicId),
                removedTopicModlog.created_at,
                'remove_topic',
                tx,
              ),
            )
          : null;
      const topicPosts =
        topicId && fresh('moderation', removedTopicModlog.alert_since)
          ? (
              await tx
                .select({
                  post_id: posts.post_id,
                  author_uid: posts.author_uid,
                  title: posts.title,
                })
                .from(posts)
                .where(eq(posts.topic_id, topicId))
            ).filter((p) => !deleted || deleted.has(p.post_id))
          : [];
      const authorUids = new Set(topicPosts.map((p) => p.author_uid));
      const relevantUsers = usersList.filter(
        (u) => u.user_id !== null && authorUids.has(u.user_id),
      );

      const jobs: PendingNotification[] = [];
      for (const user of relevantUsers) {
        const postsDeleted = topicPosts.filter(
          (topicPost) => topicPost.author_uid === user.user_id,
        );

        jobs.push({
          job_id: notificationDedupeKey.modlog(removedTopicModlog.id, user.telegram_id),
          recipe: 'sendRemovedTopicNotification',
          payload: {
            user,
            postsDeleted: postsDeleted.map(({ title }) => ({ title })),
            modLog: removedTopicModlog,
          },
        });
      }

      if (topicId && !retentionLive()) await markTopicPostsDeleted(topicId);
      await commitNotifications(jobs, { modlogId: removedTopicModlog.id }, tx);
    });
  }

  const deletedReplyModlogs = await findUncheckedModLogs('delete_reply');

  for (const deletedReplyModlog of deletedReplyModlogs) {
    if (retentionLive()) {
      if (deletedReplyModlog.post_id)
        await confirmDeletion(
          eq(posts.post_id, deletedReplyModlog.post_id),
          deletedReplyModlog.created_at,
          'delete_reply',
        );
      await setModLogChecked(deletedReplyModlog);
      continue;
    }
    const post = deletedReplyModlog.post_id
      ? await findOnePostByPostId(deletedReplyModlog.post_id)
      : undefined;

    if (!post) {
      await setModLogChecked(deletedReplyModlog);
      continue;
    }

    await markPostAsDeleted(post.post_id);
    await cancelScheduledPostRescrapes([post.post_id]);
    await setModLogChecked(deletedReplyModlog);
  }

  const nukedUserModlogs = await findUncheckedModLogs('nuke_user');

  for (const nukedUserModlog of nukedUserModlogs) {
    const uid = nukedUserModlog.user_id;
    if (!Number.isInteger(uid) || uid <= 0) {
      logger.warn({ modlogId: nukedUserModlog.id }, 'Skipping nuke without a valid user ID');
    } else if (retentionLive()) {
      await confirmDeletion(eq(posts.author_uid, uid), nukedUserModlog.created_at, 'nuke_user');
    } else {
      const cutoff = subDays(new Date(), 8);
      let after = 0;
      while (true) {
        const batch = await db
          .select({ post_id: posts.post_id, date: posts.date })
          .from(posts)
          .where(and(eq(posts.author_uid, uid), gt(posts.post_id, after)))
          .orderBy(asc(posts.post_id))
          .limit(500);
        for (const row of batch) await markPostAsDeleted(row.post_id);
        await cancelScheduledPostRescrapes(
          batch.filter((row) => row.date >= cutoff).map((row) => row.post_id),
        );
        if (batch.length < 500) break;
        after = batch.at(-1)!.post_id;
      }
    }
    await setModLogChecked(nukedUserModlog);
  }

  for (const sigBanType of ['sig_ban', 'sig_ban_removed'] as const) {
    const sigBanModlogs = await findUncheckedModLogs(sigBanType);

    for (const sigBanModlog of sigBanModlogs) {
      const jobs: PendingNotification[] = usersList
        .filter((user) => sigBanModlog.user_id > 0 && user.user_id === sigBanModlog.user_id)
        .map((user) => ({
          job_id: notificationDedupeKey.modlog(sigBanModlog.id, user.telegram_id),
          recipe: 'sendSigBanNotification',
          payload: { user, modLog: sigBanModlog },
        }));
      await commitNotifications(jobs, { modlogId: sigBanModlog.id });
    }
  }
}
