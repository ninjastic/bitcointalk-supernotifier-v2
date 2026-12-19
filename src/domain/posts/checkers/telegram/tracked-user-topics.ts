import type { TopicWithPost } from '##/domain/posts/topics';
import type { NotificationResult, RecipeMetadata } from '##/platform/queues/types';

import { NotificationType } from '##/domain/notifications/notifications';
import { shouldNotifyUser } from '##/platform/forum/utils';
import logger from '##/platform/logger';

import type { PreparedTrackedUserContext } from './prepared-checker-data';

type Result = NotificationResult<RecipeMetadata['sendTrackedUserNotification']>;

interface Params {
  topics: TopicWithPost[];
  context: PreparedTrackedUserContext;
}

function processTopic(topic: TopicWithPost, context: PreparedTrackedUserContext): Result[] {
  const data: Result[] = [];
  const trackedUsersWithMatchingTopics =
    context.trackedUsersByUsername.get(topic.post.author.toLowerCase()) ?? [];

  for (const trackedUser of trackedUsersWithMatchingTopics) {
    try {
      const user = trackedUser.user;
      if (!user) continue;
      const { post } = topic;

      if (!trackedUser.only_topics) continue;
      if (!shouldNotifyUser(post, user, [], [])) continue;

      data.push({
        userId: user.id,
        type: NotificationType.TRACKED_USER,
        metadata: { post, user, isTopic: true },
      });
    } catch (error) {
      logger.error(
        { error, topicId: topic.topic_id, telegramId: trackedUser.user?.telegram_id },
        `Error processing user ${trackedUser.user?.telegram_id} for topic ${topic.topic_id}`,
      );
    }
  }

  return data;
}

export async function telegramTrackedUserTopicsChecker({
  topics,
  context,
}: Params): Promise<Result[]> {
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
