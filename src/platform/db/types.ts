import type { InferInsertModel, InferSelectModel } from 'drizzle-orm';

import type {
  addresses,
  advancedMatchAuthors,
  advancedMatchBoards,
  advancedMatches,
  advancedMatchTopics,
  boards,
  ignoredBoards,
  ignoredTopics,
  ignoredUsers,
  merits,
  modlog,
  modlogScrapeState,
  notificationApiKeys,
  notifications,
  posts,
  postsAddresses,
  postsHistory,
  postsMissing,
  postsVersions,
  topics,
  topicsMissing,
  trackedBoards,
  trackedPhrases,
  trackedTopics,
  trackedTopicsUsers,
  trackedUsers,
  users,
} from './schema';

export type User = InferSelectModel<typeof users>;
export type NewUser = InferInsertModel<typeof users>;

export type IgnoredUser = InferSelectModel<typeof ignoredUsers>;
export type NewIgnoredUser = InferInsertModel<typeof ignoredUsers>;

export type NotificationApiKey = InferSelectModel<typeof notificationApiKeys>;
export type NewNotificationApiKey = InferInsertModel<typeof notificationApiKeys>;

export type Board = InferSelectModel<typeof boards>;
export type NewBoard = InferInsertModel<typeof boards>;

export type Post = InferSelectModel<typeof posts>;
export type NewPost = InferInsertModel<typeof posts>;

export type Topic = InferSelectModel<typeof topics>;
export type NewTopic = InferInsertModel<typeof topics>;

export type PostHistory = InferSelectModel<typeof postsHistory>;
export type NewPostHistory = InferInsertModel<typeof postsHistory>;

export type PostVersion = InferSelectModel<typeof postsVersions>;
export type NewPostVersion = InferInsertModel<typeof postsVersions>;

export type PostMissing = InferSelectModel<typeof postsMissing>;
export type TopicMissing = InferSelectModel<typeof topicsMissing>;

export type Address = InferSelectModel<typeof addresses>;
export type NewAddress = InferInsertModel<typeof addresses>;

export type PostAddress = InferSelectModel<typeof postsAddresses>;
export type NewPostAddress = InferInsertModel<typeof postsAddresses>;

export type TrackedBoard = InferSelectModel<typeof trackedBoards>;
export type NewTrackedBoard = InferInsertModel<typeof trackedBoards>;

export type IgnoredBoard = InferSelectModel<typeof ignoredBoards>;
export type NewIgnoredBoard = InferInsertModel<typeof ignoredBoards>;

export type TrackedTopic = InferSelectModel<typeof trackedTopics>;
export type NewTrackedTopic = InferInsertModel<typeof trackedTopics>;

export type TrackedTopicUser = InferSelectModel<typeof trackedTopicsUsers>;
export type NewTrackedTopicUser = InferInsertModel<typeof trackedTopicsUsers>;

export type IgnoredTopic = InferSelectModel<typeof ignoredTopics>;
export type NewIgnoredTopic = InferInsertModel<typeof ignoredTopics>;

export type TrackedPhrase = InferSelectModel<typeof trackedPhrases>;
export type NewTrackedPhrase = InferInsertModel<typeof trackedPhrases>;

export type TrackedUser = InferSelectModel<typeof trackedUsers>;
export type NewTrackedUser = InferInsertModel<typeof trackedUsers>;

export type AdvancedMatch = InferSelectModel<typeof advancedMatches>;
export type NewAdvancedMatch = InferInsertModel<typeof advancedMatches>;

export type AdvancedMatchAuthor = InferSelectModel<typeof advancedMatchAuthors>;
export type AdvancedMatchBoard = InferSelectModel<typeof advancedMatchBoards>;
export type AdvancedMatchTopic = InferSelectModel<typeof advancedMatchTopics>;

export type AdvancedMatchBoardWithBoard = AdvancedMatchBoard & {
  board?: Board | null;
};

export type AdvancedMatchTopicWithTopic = AdvancedMatchTopic & {
  topic?: (Topic & { post?: Post | null }) | null;
};

export type AdvancedMatchWithRelations = AdvancedMatch & {
  user?: User | null;
  authors: AdvancedMatchAuthor[];
  boards: AdvancedMatchBoardWithBoard[];
  topics: AdvancedMatchTopicWithTopic[];
};

export type Merit = InferSelectModel<typeof merits>;
export type NewMerit = InferInsertModel<typeof merits>;
export type MeritWithPost = Merit & { post: Post };
export type TopicWithPost = Topic & { post: Post };

export type ModLog = InferSelectModel<typeof modlog>;
export type NewModLog = InferInsertModel<typeof modlog>;

export type ModLogScrapeState = InferSelectModel<typeof modlogScrapeState>;

export interface DeleteResult {
  affected: number;
}

export enum NotificationType {
  POST_MENTION = 'post_mention',
  MERIT = 'merit',
  TRACKED_TOPIC = 'tracked_topic',
  TRACKED_BOARD = 'tracked_board',
  TRACKED_USER = 'tracked_user',
  TRACKED_PHRASE = 'tracked_phrase',
  ADVANCED_MATCH = 'advanced_match',
  AUTO_TRACK_TOPIC_REQUEST = 'auto_track_topic_request',
  REMOVE_TOPIC = 'remove_topic',
  SIG_BAN = 'sig_ban',
  SIG_BAN_REMOVED = 'sig_ban_removed',
}

export interface PostMentionData {
  post_id: number;
  history: boolean;
}

export interface MeritData {
  post_id: number;
  merit_id: string;
}

export interface TrackedTopicData {
  post_id: number;
}

export interface TrackedBoardData {
  post_id: number;
  board_id: number;
}

export interface TrackedUserData {
  post_id: number;
  author: string;
}

export interface TrackedPhraseData {
  post_id: number;
  phrase: string;
}

export interface AdvancedMatchData {
  post_id: number;
  advanced_match_id: string;
}

export interface AutoTrackTopicRequestData {
  topic_id: number;
  post_id: number;
}

export interface SigBanData {
  user_id: number;
}

export interface RemoveTopicData {
  topic_id: number;
  user_id: number;
  posts_removed_count: number;
}

type NotificationRowBase = Omit<InferSelectModel<typeof notifications>, 'type' | 'metadata'>;

export interface PostMentionNotification extends NotificationRowBase {
  type: NotificationType.POST_MENTION;
  metadata: PostMentionData;
}

export interface MeritNotification extends NotificationRowBase {
  type: NotificationType.MERIT;
  metadata: MeritData;
}

export interface TrackedTopicNotification extends NotificationRowBase {
  type: NotificationType.TRACKED_TOPIC;
  metadata: TrackedTopicData;
}

export interface TrackedBoardNotification extends NotificationRowBase {
  type: NotificationType.TRACKED_BOARD;
  metadata: TrackedBoardData;
}

export interface TrackedUserNotification extends NotificationRowBase {
  type: NotificationType.TRACKED_USER;
  metadata: TrackedUserData;
}

export interface TrackedPhraseNotification extends NotificationRowBase {
  type: NotificationType.TRACKED_PHRASE;
  metadata: TrackedPhraseData;
}

export interface AdvancedMatchNotification extends NotificationRowBase {
  type: NotificationType.ADVANCED_MATCH;
  metadata: AdvancedMatchData;
}

export interface AutoTrackTopicRequestNotification extends NotificationRowBase {
  type: NotificationType.AUTO_TRACK_TOPIC_REQUEST;
  metadata: AutoTrackTopicRequestData;
}

export interface SigBanNotification extends NotificationRowBase {
  type: NotificationType.SIG_BAN;
  metadata: SigBanData;
}

export interface SigBanRemovedNotification extends NotificationRowBase {
  type: NotificationType.SIG_BAN_REMOVED;
  metadata: SigBanData;
}

export interface RemoveTopicNotification extends NotificationRowBase {
  type: NotificationType.REMOVE_TOPIC;
  metadata: RemoveTopicData;
}

export type Notification =
  | PostMentionNotification
  | MeritNotification
  | TrackedTopicNotification
  | TrackedBoardNotification
  | TrackedUserNotification
  | TrackedPhraseNotification
  | AdvancedMatchNotification
  | AutoTrackTopicRequestNotification
  | SigBanNotification
  | SigBanRemovedNotification
  | RemoveTopicNotification;

export interface NotificationMetadataByType {
  [NotificationType.POST_MENTION]: PostMentionData;
  [NotificationType.MERIT]: MeritData;
  [NotificationType.TRACKED_TOPIC]: TrackedTopicData;
  [NotificationType.TRACKED_BOARD]: TrackedBoardData;
  [NotificationType.TRACKED_USER]: TrackedUserData;
  [NotificationType.TRACKED_PHRASE]: TrackedPhraseData;
  [NotificationType.ADVANCED_MATCH]: AdvancedMatchData;
  [NotificationType.AUTO_TRACK_TOPIC_REQUEST]: AutoTrackTopicRequestData;
  [NotificationType.REMOVE_TOPIC]: RemoveTopicData;
  [NotificationType.SIG_BAN]: SigBanData;
  [NotificationType.SIG_BAN_REMOVED]: SigBanData;
}

export interface NotificationByType {
  [NotificationType.POST_MENTION]: PostMentionNotification;
  [NotificationType.MERIT]: MeritNotification;
  [NotificationType.TRACKED_TOPIC]: TrackedTopicNotification;
  [NotificationType.TRACKED_BOARD]: TrackedBoardNotification;
  [NotificationType.TRACKED_USER]: TrackedUserNotification;
  [NotificationType.TRACKED_PHRASE]: TrackedPhraseNotification;
  [NotificationType.ADVANCED_MATCH]: AdvancedMatchNotification;
  [NotificationType.AUTO_TRACK_TOPIC_REQUEST]: AutoTrackTopicRequestNotification;
  [NotificationType.REMOVE_TOPIC]: RemoveTopicNotification;
  [NotificationType.SIG_BAN]: SigBanNotification;
  [NotificationType.SIG_BAN_REMOVED]: SigBanRemovedNotification;
}
