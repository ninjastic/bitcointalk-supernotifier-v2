import type {
  AdvancedMatchWithRelations,
  Merit,
  ModLog,
  NotificationType,
  Post,
  PostVersion,
  Topic,
  TopicWithPost,
  TrackedBoard,
  TrackedPhrase,
  User,
} from '##/platform/db/types';
import type { Job } from 'bullmq';

export type RecipeNames =
  | 'sendMentionNotification'
  | 'sendMeritNotification'
  | 'sendTopicTrackingNotification'
  | 'sendRemovedTopicNotification'
  | 'sendPhraseTrackingNotification'
  | 'sendTrackedBoardNotification'
  | 'sendTrackedUserNotification'
  | 'sendAdvancedMatchNotification'
  | 'sendApiNotification'
  | 'sendAutoTrackTopicRequestNotification'
  | 'sendSigBanNotification';

export type MentionType = 'username' | 'alternative_username' | 'direct_mention' | 'quoted_mention';

export interface ParsedPostResult {
  success: boolean;
  failedReason: string | null;
  scrapedForumDate?: Date;
  post: Post | null;
  topic?: Topic;
  pagePosts: Post[];
}

export interface ParsedTopicPostResult {
  success: boolean;
  post: Post | null;
  failedReason: string | null;
  topic?: Topic;
}

export interface ForumScraperQueueRecipes {
  scrapePost: { input: { post_id: number; topic_id?: number }; output: ParsedPostResult };
  scrapeTopic: { input: { topic_id: number }; output: ParsedTopicPostResult };
  scrapeUserMeritCount: { input: { uid: number }; output: number };
  scrapePostForChanges: { input: { post_id: number; topic_id?: number }; output: PostVersion[] };
}

export type ForumScraperQueueJobName = keyof ForumScraperQueueRecipes;

export type ForumScraperQueueInput<T extends ForumScraperQueueJobName> =
  ForumScraperQueueRecipes[T]['input'];

export type ForumScraperQueueOutput<T extends ForumScraperQueueJobName> =
  ForumScraperQueueRecipes[T]['output'];

export type ForumScraperJobRecipes = {
  [K in ForumScraperQueueJobName]: (
    job: Job<ForumScraperQueueInput<K>, ForumScraperQueueOutput<K>, K>,
  ) => Promise<ForumScraperQueueOutput<K>>;
};

interface SendMeritNotificationMetadata {
  merit: Merit;
  user: User;
  scrapedPostTitle: string | null;
}
interface SendMentionNotificationMetadata {
  post: Post;
  user: User;
  history: boolean;
  mentionType: MentionType;
}
interface SendTopicTrackingNotificationMetadata {
  post: Post;
  user: User;
}
interface SendPhraseTrackingNotificationMetadata {
  post: Post;
  user: User;
  trackedPhrase: TrackedPhrase;
}
interface SendTrackedBoardNotificationMetadata {
  post: Post;
  user: User;
  trackedBoard: TrackedBoard;
}
interface SendTrackedUserNotificationMetadata {
  post: Post;
  user: User;
  isTopic: boolean;
}
interface SendAdvancedMatchNotificationMetadata {
  post: Post;
  user: User;
  advancedMatch: AdvancedMatchWithRelations;
}
interface SendRemovedTopicNotificationMetadata {
  postsDeleted: Pick<Post, 'title'>[];
  user: User;
  modLog: ModLog;
}
interface SendAutoTrackTopicRequestNotificationMetadata {
  topic: TopicWithPost;
  user: User;
}
interface SendSigBanNotificationMetadata {
  user: User;
  modLog: ModLog;
}
interface SendApiNotificationMetadata {
  telegram_id: string;
  message: string;
}

export interface RecipeMetadata {
  sendMeritNotification: SendMeritNotificationMetadata;
  sendMentionNotification: SendMentionNotificationMetadata;
  sendTopicTrackingNotification: SendTopicTrackingNotificationMetadata;
  sendPhraseTrackingNotification: SendPhraseTrackingNotificationMetadata;
  sendTrackedBoardNotification: SendTrackedBoardNotificationMetadata;
  sendTrackedUserNotification: SendTrackedUserNotificationMetadata;
  sendAdvancedMatchNotification: SendAdvancedMatchNotificationMetadata;
  sendRemovedTopicNotification: SendRemovedTopicNotificationMetadata;
  sendAutoTrackTopicRequestNotification: SendAutoTrackTopicRequestNotificationMetadata;
  sendSigBanNotification: SendSigBanNotificationMetadata;
  sendApiNotification: SendApiNotificationMetadata;
}

export interface TelegramJobMetadata extends RecipeMetadata {
  deleteFeedback: { chatId: number; messageId: number };
}

export type JobRecipe = {
  [K in keyof TelegramJobMetadata]: (job: Job<TelegramJobMetadata[K], unknown, K>) => Promise<void>;
};

export interface NotificationResult<T extends RecipeMetadata[keyof RecipeMetadata]> {
  userId: string;
  type: NotificationType;
  metadata: T;
}
