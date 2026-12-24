import { evaluateAutoTrackRule } from '../rules';
import type { TopicWithPost } from '##/domain/posts/topics';
import type { NotificationResult, RecipeMetadata } from '##/platform/queues/types';

import { NotificationType } from '##/domain/notifications/notifications';
import logger from '##/platform/logger';

import type { CheckerContext } from './prepared-checker-data';

type Result = NotificationResult<RecipeMetadata['sendAutoTrackTopicRequestNotification']>;

interface Params {
  topics: TopicWithPost[];
  context: CheckerContext;
}

function processTopic(topic: TopicWithPost, context: CheckerContext): Result[] {
  const data: Result[] = [];
  const matchingUsers = context.autoTrackUsersByUid.get(topic.post.author_uid) ?? [];

  for (const user of matchingUsers) {
    try {
      const post = topic.post;
      if (
        evaluateAutoTrackRule({ post, user, ignoreIndex: context.ignoreIndex, isTopicOp: true })
          .status !== 'would_notify'
      )
        continue;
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

export function telegramAutoTrackTopicsChecker({ topics, context }: Params): Result[] {
  const data: Result[] = [];

  for (const topic of topics) {
    try {
      data.push(...processTopic(topic, context));
    } catch (error) {
      logger.error({ error, topicId: topic.topic_id }, `Error processing topic ${topic.id}`);
    }
  }

  return data;
}
