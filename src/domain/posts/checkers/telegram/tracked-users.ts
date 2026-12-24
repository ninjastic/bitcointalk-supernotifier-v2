import { evaluateTrackedUserRule } from '../rules';
import type { Post } from '##/platform/db/types';
import type { NotificationResult, RecipeMetadata } from '##/platform/queues/types';

import { NotificationType } from '##/domain/notifications/notifications';
import logger from '##/platform/logger';

import type { CheckerContext } from './prepared-checker-data';

type Result = NotificationResult<RecipeMetadata['sendTrackedUserNotification']>;

interface Params {
  posts: Post[];
  isTopic?: boolean;
  context: CheckerContext;
}

function processPost(post: Post, context: CheckerContext, isTopic: boolean): Result[] {
  const data: Result[] = [];
  const trackedUsersWithMatchingPosts =
    context.trackedUsersByUsername.get(post.author.toLowerCase()) ?? [];

  for (const trackedUser of trackedUsersWithMatchingPosts) {
    try {
      if (trackedUser.only_topics !== isTopic) continue;
      const user = context.usersByTelegramId.get(trackedUser.telegram_id);
      if (!user) continue;
      if (
        evaluateTrackedUserRule({
          post,
          user,
          ignoreIndex: context.ignoreIndex,
          trackedUser,
          isTopicOp: isTopic,
        }).status !== 'would_notify'
      )
        continue;
      data.push({
        userId: user.id,
        type: NotificationType.TRACKED_USER,
        metadata: { post, user, isTopic },
      });
    } catch (error) {
      logger.error(
        { error, postId: post.post_id, telegramId: trackedUser.telegram_id },
        `Error processing user ${trackedUser.telegram_id} for post ${post.post_id}`,
      );
    }
  }

  return data;
}

export function telegramTrackedUsersChecker({ posts, context, isTopic = false }: Params): Result[] {
  const data: Result[] = [];

  for (const post of posts) {
    try {
      data.push(...processPost(post, context, isTopic));
    } catch (error) {
      logger.error({ error, postId: post.post_id }, `Error processing post ${post.post_id}`);
    }
  }

  return data;
}
