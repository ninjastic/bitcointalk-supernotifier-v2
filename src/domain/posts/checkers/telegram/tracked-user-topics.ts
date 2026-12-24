import type { TopicWithPost } from '##/domain/posts/topics';
import type { NotificationResult, RecipeMetadata } from '##/platform/queues/types';

import { NotificationType } from '##/domain/notifications/notifications';
import { shouldNotifyUserWithIndex } from '##/platform/forum/utils';
import logger from '##/platform/logger';

import type { CheckerContext } from './prepared-checker-data';

type Result = NotificationResult<RecipeMetadata['sendTrackedUserNotification']>;

interface Params {
  topics: TopicWithPost[];
  context: CheckerContext;
}

function processTopic(topic: TopicWithPost, context: CheckerContext): Result[] {
  const data: Result[] = [];
  const { post } = topic;
  const trackedUsersWithMatchingTopics =
    context.trackedUsersByUsername.get(post.author.toLowerCase()) ?? [];

  for (const trackedUser of trackedUsersWithMatchingTopics) {
    try {
      if (!trackedUser.only_topics) continue;
      const user = context.usersByTelegramId.get(trackedUser.telegram_id);
      if (!user) continue;
      if (
        !shouldNotifyUserWithIndex(post, user, context.ignoreIndex, {
          checkIgnoredAuthor: false,
          checkIgnoredTopic: false,
          checkIgnoredBoard: false,
        })
      ) {
        continue;
      }

      data.push({
        userId: user.id,
        type: NotificationType.TRACKED_USER,
        metadata: { post, user, isTopic: true },
      });
    } catch (error) {
      logger.error(
        { error, topicId: topic.topic_id, telegramId: trackedUser.telegram_id },
        `Error processing user ${trackedUser.telegram_id} for topic ${topic.topic_id}`,
      );
    }
  }

  return data;
}

export function telegramTrackedUserTopicsChecker({ topics, context }: Params): Result[] {
  const data: Result[] = [];

  for (const topic of topics) {
    try {
      data.push(...processTopic(topic, context));
    } catch (error) {
      logger.error({ error, topicId: topic.topic_id }, `Error processing topic ${topic.topic_id}`);
    }
  }

  return data;
}
