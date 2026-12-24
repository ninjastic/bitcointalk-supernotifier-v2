import type { Post } from '##/platform/db/types';
import type { NotificationResult, RecipeMetadata } from '##/platform/queues/types';

import { NotificationType } from '##/domain/notifications/notifications';
import { shouldNotifyUserWithIndex } from '##/platform/forum/utils';
import logger from '##/platform/logger';

import type { CheckerContext } from './prepared-checker-data';

type Result = NotificationResult<RecipeMetadata['sendTrackedUserNotification']>;

interface Params {
  posts: Post[];
  context: CheckerContext;
}

function processPost(post: Post, context: CheckerContext): Result[] {
  const data: Result[] = [];
  const trackedUsersWithMatchingPosts =
    context.trackedUsersByUsername.get(post.author.toLowerCase()) ?? [];

  for (const trackedUser of trackedUsersWithMatchingPosts) {
    try {
      if (trackedUser.only_topics) continue;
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
        metadata: { post, user, isTopic: false },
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

export function telegramTrackedUsersChecker({ posts, context }: Params): Result[] {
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
