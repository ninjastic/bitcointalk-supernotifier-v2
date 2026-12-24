import { evaluateAdvancedMatchRule } from '../rules';
import type { AdvancedMatchWithRelations, Post } from '##/platform/db/types';
import type { NotificationResult, RecipeMetadata } from '##/platform/queues/types';

import { NotificationType } from '##/domain/notifications/notifications';
import logger from '##/platform/logger';

import type { CheckerContext, PreparedAdvancedMatch } from './prepared-checker-data';

type Result = NotificationResult<RecipeMetadata['sendAdvancedMatchNotification']>;

interface Params {
  posts: Post[];
  isTopicOp?: boolean;
  advancedMatches: PreparedAdvancedMatch[];
  context: CheckerContext;
}

function processPost(
  post: Post,
  advancedMatches: PreparedAdvancedMatch[],
  context: CheckerContext,
  isTopicOp: boolean,
): Result[] {
  const data: Result[] = [];

  for (const prepared of advancedMatches) {
    try {
      const user = context.usersByTelegramId.get(prepared.advancedMatch.telegram_id);
      if (!user) continue;
      if (
        evaluateAdvancedMatchRule({
          post,
          user,
          ignoreIndex: context.ignoreIndex,
          rule: prepared.advancedMatch,
          prepared,
          isTopicOp,
        }).status !== 'would_notify'
      )
        continue;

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
  isTopicOp = false,
  advancedMatches,
  context,
}: Params): Result[] {
  const data: Result[] = [];

  for (const post of posts) {
    try {
      data.push(...processPost(post, advancedMatches, context, isTopicOp));
    } catch (error) {
      logger.error({ error, postId: post.post_id }, `Error processing post ${post.post_id}`);
    }
  }

  return data;
}
