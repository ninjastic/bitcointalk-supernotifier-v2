import type { NotificationResult, RecipeMetadata } from '##/platform/queues/types';

import { NotificationType } from '##/domain/notifications/notifications';
import {
  isUserMentionedInPreparedContent,
  shouldNotifyUserWithIndex,
} from '##/platform/forum/utils';
import logger from '##/platform/logger';

import type { CheckerContext, PreparedCheckerPost } from './prepared-checker-data';

type TelegramMentionsResult = NotificationResult<RecipeMetadata['sendMentionNotification']>;

interface Params {
  posts: PreparedCheckerPost[];
  postsVersions: PreparedCheckerPost[];
  context: CheckerContext;
}

function processPost(
  preparedPost: PreparedCheckerPost,
  context: CheckerContext,
): TelegramMentionsResult[] {
  const data: TelegramMentionsResult[] = [];
  const { post, preparedMentionContent } = preparedPost;

  for (const user of context.mentionUsers) {
    try {
      const { isMentioned, mentionType } = isUserMentionedInPreparedContent(
        preparedMentionContent,
        user,
        user.enable_only_direct_mentions,
        user.enable_ignore_nested_quotes,
      );
      if (!isMentioned || !mentionType) continue;
      if (!shouldNotifyUserWithIndex(post, user, context.ignoreIndex)) continue;

      data.push({
        userId: user.id,
        type: NotificationType.POST_MENTION,
        metadata: { post, user, mentionType },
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

export function telegramMentionsChecker({
  posts,
  postsVersions,
  context,
}: Params): TelegramMentionsResult[] {
  const data: TelegramMentionsResult[] = [];

  for (const post of posts) {
    try {
      data.push(...processPost(post, context));
    } catch (error) {
      logger.error(
        { error, postId: post.post.post_id },
        `Error processing post ${post.post.post_id}`,
      );
    }
  }

  for (const postVersion of postsVersions) {
    try {
      data.push(...processPost(postVersion, context));
    } catch (error) {
      logger.error(
        { error, postId: postVersion.post.post_id },
        `Error processing post version ${postVersion.post.post_id}`,
      );
    }
  }

  return data;
}
