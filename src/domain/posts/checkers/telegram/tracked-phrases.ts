import { evaluateTrackedPhraseRule } from '../rules';
import type { NotificationResult, RecipeMetadata } from '##/platform/queues/types';

import { NotificationType } from '##/domain/notifications/notifications';
import logger from '##/platform/logger';

import type {
  CheckerContext,
  PreparedCheckerPost,
  PreparedTrackedPhrase,
} from './prepared-checker-data';

type Result = NotificationResult<RecipeMetadata['sendPhraseTrackingNotification']>;

interface Params {
  posts: PreparedCheckerPost[];
  trackedPhrases: PreparedTrackedPhrase[];
  context: CheckerContext;
}

function processPost(
  preparedPost: PreparedCheckerPost,
  trackedPhrases: PreparedTrackedPhrase[],
  context: CheckerContext,
): Result[] {
  const data: Result[] = [];
  const { post, contentLower } = preparedPost;

  for (const prepared of trackedPhrases) {
    try {
      const user = context.usersByTelegramId.get(prepared.trackedPhrase.telegram_id);
      if (!user) continue;
      if (
        evaluateTrackedPhraseRule({
          post,
          user,
          ignoreIndex: context.ignoreIndex,
          phrase: prepared.trackedPhrase.phrase,
          contentLower,
          phraseLower: prepared.phraseLower,
          expression: prepared.expression,
        }).status !== 'would_notify'
      )
        continue;

      data.push({
        userId: user.id,
        type: NotificationType.TRACKED_PHRASE,
        metadata: { post, user, trackedPhrase: prepared.trackedPhrase },
      });
    } catch (error) {
      logger.error(
        { error, postId: post.post_id, telegramId: prepared.trackedPhrase.telegram_id },
        `Error processing user ${prepared.trackedPhrase.telegram_id} for post ${post.post_id}`,
      );
    }
  }

  return data;
}

export function telegramTrackedPhrasesChecker({
  posts,
  trackedPhrases,
  context,
}: Params): Result[] {
  const data: Result[] = [];

  for (const post of posts) {
    try {
      data.push(...processPost(post, trackedPhrases, context));
    } catch (error) {
      logger.error(
        { error, postId: post.post.post_id },
        `Error processing post ${post.post.post_id}`,
      );
    }
  }

  return data;
}
