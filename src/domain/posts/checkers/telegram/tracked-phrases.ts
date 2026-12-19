import type { IgnoredBoard, IgnoredTopic, IgnoredUser, Post } from '##/platform/db/types';
import type { NotificationResult, RecipeMetadata } from '##/platform/queues/types';

import { NotificationType } from '##/domain/notifications/notifications';
import { createNotificationIgnoreIndex, shouldNotifyUserWithIndex } from '##/platform/forum/utils';
import logger from '##/platform/logger';

import type { PreparedTrackedPhrase } from './prepared-checker-data';

type Result = NotificationResult<RecipeMetadata['sendPhraseTrackingNotification']>;

interface Params {
  posts: Post[];
  trackedPhrases: PreparedTrackedPhrase[];
  ignoredUsers: IgnoredUser[];
  ignoredTopics: IgnoredTopic[];
  ignoredBoards: IgnoredBoard[];
}

const isPhraseInPost = (post: Post, phraseRegex: RegExp): boolean =>
  post.content.match(phraseRegex) !== null;

function processPost(
  post: Post,
  trackedPhrases: PreparedTrackedPhrase[],
  ignoredIndex: ReturnType<typeof createNotificationIgnoreIndex>,
): Result[] {
  const data: Result[] = [];

  for (const trackedPhrase of trackedPhrases) {
    try {
      const user = trackedPhrase.trackedPhrase.user;
      if (!user) continue;

      if (!isPhraseInPost(post, trackedPhrase.expression)) continue;
      if (!shouldNotifyUserWithIndex(post, user, ignoredIndex)) continue;

      data.push({
        userId: user.id,
        type: NotificationType.TRACKED_PHRASE,
        metadata: { post, user, trackedPhrase: trackedPhrase.trackedPhrase },
      });
    } catch (error) {
      logger.error(
        { error, postId: post.post_id, telegramId: trackedPhrase.trackedPhrase.user?.telegram_id },
        `Error processing user ${trackedPhrase.trackedPhrase.user?.telegram_id} for post ${post.post_id}`,
      );
    }
  }

  return data;
}

export async function telegramTrackedPhrasesChecker({
  posts,
  trackedPhrases,
  ignoredUsers,
  ignoredTopics,
  ignoredBoards,
}: Params): Promise<Result[]> {
  const data: Result[] = [];
  const ignoredIndex = createNotificationIgnoreIndex(ignoredUsers, ignoredTopics, ignoredBoards);

  for (const post of posts) {
    try {
      data.push(...processPost(post, trackedPhrases, ignoredIndex));
    } catch (error) {
      logger.error({ error, postId: post.post_id }, `Error processing post ${post.post_id}`);
    }
  }

  return data;
}
