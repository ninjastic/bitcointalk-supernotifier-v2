import type { TopicWithPost } from '##/domain/posts/topics';
import type { User } from '##/platform/db/types';
import type { NotificationResult, RecipeMetadata } from '##/platform/queues/types';

import { NotificationType } from '##/domain/notifications/notifications';
import logger from '##/platform/logger';

type Result = NotificationResult<RecipeMetadata['sendAutoTrackTopicRequestNotification']>;

interface Params {
  topics: TopicWithPost[];
  users: User[];
}

function getUsersWithAutoTrackAndMatchingTopic(topic: TopicWithPost, usersList: User[]): User[] {
  return usersList.filter(
    (user) => user.enable_auto_track_topics && topic.post.author_uid === user.user_id,
  );
}

function processTopic(topic: TopicWithPost, usersList: User[]): Result[] {
  const data: Result[] = [];
  const matchingUsers = getUsersWithAutoTrackAndMatchingTopic(topic, usersList);

  for (const user of matchingUsers) {
    try {
      if (topic.post.notified_to.includes(user.telegram_id)) continue;
      if (user.blocked) continue;

      data.push({
        userId: user.id,
        type: NotificationType.AUTO_TRACK_TOPIC_REQUEST,
        metadata: { topic, user },
      });
    } catch (error) {
      logger.error(
        { error, telegramId: user.telegram_id, topicId: topic.topic_id },
        `Error processing user ${user.telegram_id} for topic ${topic.topic_id}`,
      );
    }
  }

  return data;
}

export async function telegramAutoTrackTopicsChecker({ topics, users }: Params): Promise<Result[]> {
  const data: Result[] = [];

  for (const topic of topics) {
    try {
      data.push(...processTopic(topic, users));
    } catch (error) {
      logger.error({ error, topicId: topic.topic_id }, `Error processing topic ${topic.id}`);
    }
  }

  return data;
}
