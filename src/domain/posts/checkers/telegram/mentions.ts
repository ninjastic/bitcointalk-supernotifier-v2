import type { IgnoredBoard, IgnoredTopic, IgnoredUser, User } from '##/platform/db/types';
import type { NotificationResult, RecipeMetadata } from '##/platform/queues/types';

import { NotificationType } from '##/domain/notifications/notifications';
import {
  createNotificationIgnoreIndex,
  isUserMentionedInPreparedContent,
  shouldNotifyUserWithIndex,
} from '##/platform/forum/utils';
import logger from '##/platform/logger';

import type { PreparedCheckerPost } from './prepared-checker-data';

type TelegramMentionsResult = NotificationResult<RecipeMetadata['sendMentionNotification']>;

interface Params {
  posts: PreparedCheckerPost[];
  postsVersions: PreparedCheckerPost[];
  users: User[];
  ignoredUsers: IgnoredUser[];
  ignoredTopics: IgnoredTopic[];
  ignoredBoards: IgnoredBoard[];
}

function processPost(
  preparedPost: PreparedCheckerPost,
  usersList: User[],
  ignoredIndex: ReturnType<typeof createNotificationIgnoreIndex>,
): TelegramMentionsResult[] {
  const data: TelegramMentionsResult[] = [];
  const { post, preparedMentionContent } = preparedPost;

  for (const user of usersList) {
    try {
      const { isMentioned, mentionType } = isUserMentionedInPreparedContent(
        preparedMentionContent,
        user,
        user.enable_only_direct_mentions,
        user.enable_ignore_nested_quotes,
      );
      if (!user.username || !isMentioned || !mentionType) continue;
      if (!shouldNotifyUserWithIndex(post, user, ignoredIndex)) continue;

      data.push({
        userId: user.id,
        type: NotificationType.POST_MENTION,
        metadata: { post, user, history: false, mentionType },
      });
    } catch (error) {
      logger.error(
        { error, postId: post.post_id, telegramId: user.telegram_id },
        `Error processing user ${user.telegram_id} for post ${post.post_id}`,
      );
    }
  }

  return data;
}

export async function telegramMentionsChecker({
  posts,
  postsVersions,
  users,
  ignoredUsers,
  ignoredTopics,
  ignoredBoards,
}: Params): Promise<TelegramMentionsResult[]> {
  const data: TelegramMentionsResult[] = [];
  const ignoredIndex = createNotificationIgnoreIndex(ignoredUsers, ignoredTopics, ignoredBoards);

  for (const post of posts) {
    try {
      data.push(...processPost(post, users, ignoredIndex));
    } catch (error) {
      logger.error(
        { error, postId: post.post.post_id },
        `Error processing post ${post.post.post_id}`,
      );
    }
  }

  for (const postVersion of postsVersions) {
    try {
      data.push(...processPost(postVersion, users, ignoredIndex));
    } catch (error) {
      logger.error(
        { error, postId: postVersion.post.post_id },
        `Error processing post version ${postVersion.post.post_id}`,
      );
    }
  }

  return data;
}
