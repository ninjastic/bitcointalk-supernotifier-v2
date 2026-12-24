import { evaluateTrackedTopicRule } from '../rules';
import type { Post } from '##/platform/db/types';
import type { NotificationResult, RecipeMetadata } from '##/platform/queues/types';

import { NotificationType } from '##/domain/notifications/notifications';
import logger from '##/platform/logger';

import type { CheckerContext } from './prepared-checker-data';

type Result = NotificationResult<RecipeMetadata['sendTopicTrackingNotification']>;

interface Params {
  posts: Post[];
  context: CheckerContext;
}

function processPost(post: Post, context: CheckerContext): Result[] {
  const data: Result[] = [];
  for (const trackedTopic of context.trackedTopicsByTopicId.get(post.topic_id) ?? []) {
    const trackingTelegramId = trackedTopic.telegram_id;
    try {
      const user = context.usersByTelegramId.get(trackingTelegramId);
      if (!user) continue;

      const trackedTopicUsers =
        context.trackedTopicUsersByKey.get(`${user.telegram_id}:${post.topic_id}`) ?? [];

      if (
        evaluateTrackedTopicRule({
          post,
          user,
          ignoreIndex: context.ignoreIndex,
          trackedTopic,
          trackedTopicUsers,
        }).status !== 'would_notify'
      )
        continue;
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

export function telegramTrackedTopicsChecker({ posts, context }: Params): Result[] {
  const data: Result[] = [];

  for (const post of posts) {
    try {
      data.push(...processPost(post, context));
    } catch (error) {
      logger.error({ error, postId: post.post_id }, `Error processing post ${post.post_id}`);
    }
  }

  return data;
}
