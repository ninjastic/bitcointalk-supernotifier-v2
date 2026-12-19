import type { TrackedBoardWithRelations } from '##/domain/tracking/tracked-boards';
import type { TrackedPhraseWithUser } from '##/domain/tracking/tracked-phrases';
import type { TrackedUserWithUser } from '##/domain/tracking/tracked-users';
import type {
  AdvancedMatchWithRelations,
  Post,
  TrackedTopic,
  TrackedTopicUser,
  User,
} from '##/platform/db/types';
import type { NotificationIgnoreIndex, PreparedPostMentionContent } from '##/platform/forum/utils';

export interface PreparedCheckerPost {
  post: Post;
  preparedMentionContent: PreparedPostMentionContent;
}

export interface PreparedTrackedPhrase {
  trackedPhrase: TrackedPhraseWithUser;
  expression: RegExp;
}

export interface PreparedAdvancedMatch {
  advancedMatch: AdvancedMatchWithRelations;
  titleExpression: RegExp | null;
  contentExpression: RegExp | null;
}

export interface PreparedTrackedTopicContext {
  trackedTopicsByTopicId: Map<number, TrackedTopic>;
  usersByTelegramId: Map<string, User>;
  trackedTopicUsersByKey: Map<string, TrackedTopicUser[]>;
  ignoredIndex: NotificationIgnoreIndex;
}

export interface PreparedTrackedUserContext {
  trackedUsersByUsername: Map<string, TrackedUserWithUser[]>;
}

export interface PreparedTrackedBoardContext {
  trackedBoardsByBoardId: Map<number, TrackedBoardWithRelations[]>;
  ignoredIndex: NotificationIgnoreIndex;
}
