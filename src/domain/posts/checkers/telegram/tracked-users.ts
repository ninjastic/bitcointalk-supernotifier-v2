import type { Post, User } from '##/platform/db/types';
import type { NotificationResult, RecipeMetadata } from '##/platform/queues/types';

import { NotificationType } from '##/domain/notifications/notifications';
import logger from '##/platform/logger';

import type { PreparedTrackedUserContext } from './prepared-checker-data';

type Result = NotificationResult<RecipeMetadata['sendTrackedUserNotification']>;

interface Params {
  posts: Post[];
  context: PreparedTrackedUserContext;
}

function shouldNotifyUser(post: Post, user: User): boolean {
  const isSameUsername = user.username && post.author.toLowerCase() === user.username.toLowerCase();
  const isSameUid = user.user_id && post.author_uid === user.user_id;
  const isAlreadyNotified = post.notified_to.includes(user.telegram_id);
  const isUserBlocked = user.blocked;

  return !(isSameUsername || isSameUid || isAlreadyNotified || isUserBlocked);
}

function processPost(post: Post, context: PreparedTrackedUserContext): Result[] {
  const data: Result[] = [];
  const trackedUsersWithMatchingPosts =
    context.trackedUsersByUsername.get(post.author.toLowerCase()) ?? [];

  for (const trackedUser of trackedUsersWithMatchingPosts) {
    try {
      const user = trackedUser.user;
      if (!user) continue;
      if (trackedUser.only_topics) continue;
      if (!shouldNotifyUser(post, user)) continue;

      data.push({
        userId: user.id,
        type: NotificationType.TRACKED_USER,
        metadata: { post, user, isTopic: false },
      });
    } catch (error) {
      logger.error(
        { error, postId: post.post_id, telegramId: trackedUser.user?.telegram_id },
        `Error processing user ${trackedUser.user?.telegram_id} for post ${post.post_id}`,
      );
    }
  }

  return data;
}

export async function telegramTrackedUsersChecker({ posts, context }: Params): Promise<Result[]> {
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
