import type { AdvancedMatchWithRelations, Post } from '##/platform/db/types';
import type { NotificationResult, RecipeMetadata } from '##/platform/queues/types';

import { NotificationType } from '##/domain/notifications/notifications';
import { shouldNotifyUserWithIndex } from '##/platform/forum/utils';
import logger from '##/platform/logger';

import type { CheckerContext, PreparedAdvancedMatch } from './prepared-checker-data';

type Result = NotificationResult<RecipeMetadata['sendAdvancedMatchNotification']>;

interface Params {
  posts: Post[];
  advancedMatches: PreparedAdvancedMatch[];
  context: CheckerContext;
}

function isAdvancedMatchInPost(post: Post, prepared: PreparedAdvancedMatch): boolean {
  if (prepared.boardIds && (post.board_id === null || !prepared.boardIds.has(post.board_id))) {
    return false;
  }

  if (prepared.topicIds && !prepared.topicIds.has(post.topic_id)) {
    return false;
  }

  if (prepared.authorsLower && !prepared.authorsLower.has(post.author.toLowerCase())) {
    return false;
  }

  if (prepared.titleExpression && !prepared.titleExpression.test(post.title)) {
    return false;
  }

  if (prepared.contentExpression && !prepared.contentExpression.test(post.content)) {
    return false;
  }

  return true;
}

function processPost(
  post: Post,
  advancedMatches: PreparedAdvancedMatch[],
  context: CheckerContext,
): Result[] {
  const data: Result[] = [];

  for (const prepared of advancedMatches) {
    try {
      if (!isAdvancedMatchInPost(post, prepared)) continue;

      const user = context.usersByTelegramId.get(prepared.advancedMatch.telegram_id);
      if (!user) continue;
      if (!shouldNotifyUserWithIndex(post, user, context.ignoreIndex)) continue;

      const hydratedMatch: AdvancedMatchWithRelations = {
        ...prepared.advancedMatch,
        boards: prepared.advancedMatch.boards.map((board) => ({
          ...board,
          board: (context.boardsById.get(board.board_id) ??
            null) as AdvancedMatchWithRelations['boards'][number]['board'],
        })),
      };

      data.push({
        userId: user.id,
        type: NotificationType.ADVANCED_MATCH,
        metadata: { post, user, advancedMatch: hydratedMatch },
      });
    } catch (error) {
      logger.error(
        { error, postId: post.post_id, telegramId: prepared.advancedMatch.telegram_id },
        `Error processing advanced match ${prepared.advancedMatch.id} for post ${post.post_id}`,
      );
    }
  }

  return data;
}

export function telegramAdvancedMatchesChecker({
  posts,
  advancedMatches,
  context,
}: Params): Result[] {
  const data: Result[] = [];

  for (const post of posts) {
    try {
      data.push(...processPost(post, advancedMatches, context));
    } catch (error) {
      logger.error({ error, postId: post.post_id }, `Error processing post ${post.post_id}`);
    }
  }

  return data;
}
