import type { BoardSummary } from '##/domain/posts/boards';
import type { CheckerAdvancedMatch } from '##/domain/tracking/advanced-matches';
import type {
  Post,
  TrackedBoard,
  TrackedPhrase,
  TrackedTopic,
  TrackedTopicUser,
  TrackedUser,
  User,
} from '##/platform/db/types';
import type { NotificationIgnoreIndex, PreparedPostMentionContent } from '##/platform/forum/utils';

export interface PreparedCheckerPost {
  post: Post;
  preparedMentionContent: PreparedPostMentionContent;
  contentLower: string;
}

export interface PreparedTrackedPhrase {
  trackedPhrase: TrackedPhrase;
  phraseLower: string;
  expression: RegExp;
}

export interface PreparedAdvancedMatch {
  advancedMatch: CheckerAdvancedMatch;
  titleExpression: RegExp | null;
  contentExpression: RegExp | null;
  authorsLower: Set<string> | null;
  boardIds: Set<number> | null;
  topicIds: Set<number> | null;
}

export interface CheckerContext {
  usersByTelegramId: Map<string, User>;
  mentionUsers: User[];
  autoTrackUsersByUid: Map<number, User[]>;
  boardsById: Map<number, BoardSummary>;
  ignoreIndex: NotificationIgnoreIndex;
  trackedTopicsByTopicId: Map<number, TrackedTopic[]>;
  trackedTopicUsersByKey: Map<string, TrackedTopicUser[]>;
  trackedUsersByUsername: Map<string, TrackedUser[]>;
  trackedBoardsByBoardId: Map<number, TrackedBoard[]>;
}
