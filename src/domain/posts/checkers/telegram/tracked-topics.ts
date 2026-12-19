import type { Post } from '##/platform/db/types';
import type { NotificationResult, RecipeMetadata } from '##/platform/queues/types';

import { NotificationType } from '##/domain/notifications/notifications';
import { shouldNotifyUserWithIndex } from '##/platform/forum/utils';
import logger from '##/platform/logger';

import type { PreparedTrackedTopicContext } from './prepared-checker-data';

type Result = NotificationResult<RecipeMetadata['sendTopicTrackingNotification']>;

interface Params {
  posts: Post[];
  context: PreparedTrackedTopicContext;
}

async function processPost(post: Post, context: PreparedTrackedTopicContext): Promise<Result[]> {
  const data: Result[] = [];
  const trackedTopic = context.trackedTopicsByTopicId.get(post.topic_id);

  if (!trackedTopic) {
    return data;
  }

  for (const trackingTelegramId of trackedTopic.tracking) {
    try {
      const user = context.usersByTelegramId.get(trackingTelegramId);

      if (!user) {
        logger.error(
          { post_id: post.post_id, trackedTopic_id: trackedTopic.topic_id, trackingTelegramId },
          `User not found for trackingTelegramId ${trackingTelegramId}`,
        );
        continue;
      }

      if (!shouldNotifyUserWithIndex(post, user, context.ignoredIndex)) continue;

      const trackedTopicUsers =
        context.trackedTopicUsersByKey.get(`${user.telegram_id}:${post.topic_id}`) ?? [];

      const isAuthorWhitelisted = trackedTopicUsers.find(
        (trackedTopicUser) => trackedTopicUser.username.toLowerCase() === post.author.toLowerCase(),
      );

      if (trackedTopicUsers.length && !isAuthorWhitelisted) continue;

      data.push({
        userId: user.id,
        type: NotificationType.TRACKED_TOPIC,
        metadata: { post, user },
      });
    } catch (error) {
      logger.error(
        { error, postId: post.post_id, trackingTelegramId },
        `Error processing user ${trackingTelegramId} for post ${post.post_id}`,
      );
    }
  }

  return data;
}

export async function telegramTrackedTopicsChecker({ posts, context }: Params): Promise<Result[]> {
  const data: Result[] = [];

  for (const post of posts) {
    try {
      data.push(...(await processPost(post, context)));
    } catch (error) {
      logger.error({ error, postId: post.post_id }, `Error processing post ${post.post_id}`);
    }
  }

  return data;
}
