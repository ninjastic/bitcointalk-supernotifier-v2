import { relations } from 'drizzle-orm';

import {
  advancedMatchAuthors,
  advancedMatchBoards,
  advancedMatches,
  advancedMatchTopics,
} from './advanced-matches';
import { merits } from './merits';
import { notifications } from './notifications';
import { boards, posts, postsAddresses, postsHistory, postsVersions, topics } from './posts';
import {
  ignoredBoards,
  ignoredTopics,
  trackedBoards,
  trackedPhrases,
  trackedTopics,
  trackedTopicsUsers,
  trackedUsers,
} from './tracking';
import { ignoredUsers, notificationApiKeys, users } from './users';

export const usersRelations = relations(users, ({ many }) => ({
  trackedTopics: many(trackedTopics),
  ignoredTopics: many(ignoredTopics),
  ignoredUsers: many(ignoredUsers),
  notificationApiKeys: many(notificationApiKeys),
  notifications: many(notifications),
  trackedBoards: many(trackedBoards),
  ignoredBoards: many(ignoredBoards),
  trackedPhrases: many(trackedPhrases),
  trackedUsers: many(trackedUsers),
  trackedTopicsUsers: many(trackedTopicsUsers),
  advancedMatches: many(advancedMatches),
}));

export const notificationApiKeysRelations = relations(notificationApiKeys, ({ one }) => ({
  user: one(users, {
    fields: [notificationApiKeys.telegram_id],
    references: [users.telegram_id],
  }),
}));

export const notificationsRelations = relations(notifications, ({ one }) => ({
  user: one(users, {
    fields: [notifications.telegram_id],
    references: [users.telegram_id],
  }),
}));

export const boardsRelations = relations(boards, ({ many }) => ({
  trackedBoards: many(trackedBoards),
  ignoredBoards: many(ignoredBoards),
  advancedMatchBoards: many(advancedMatchBoards),
}));

export const postsRelations = relations(posts, ({ many }) => ({
  merits: many(merits),
  topics: many(topics),
  trackedTopics: many(trackedTopics),
  ignoredTopics: many(ignoredTopics),
  history: many(postsHistory),
  versions: many(postsVersions),
  addresses: many(postsAddresses),
}));

export const topicsRelations = relations(topics, ({ one, many }) => ({
  post: one(posts, {
    fields: [topics.post_id],
    references: [posts.post_id],
  }),
  advancedMatchTopics: many(advancedMatchTopics),
}));

export const meritsRelations = relations(merits, ({ one }) => ({
  post: one(posts, {
    fields: [merits.post_id],
    references: [posts.post_id],
  }),
}));

export const postsHistoryRelations = relations(postsHistory, ({ one }) => ({
  post: one(posts, {
    fields: [postsHistory.post_id],
    references: [posts.post_id],
  }),
}));

export const postsVersionsRelations = relations(postsVersions, ({ one }) => ({
  post: one(posts, {
    fields: [postsVersions.post_id],
    references: [posts.post_id],
  }),
}));

export const postsAddressesRelations = relations(postsAddresses, ({ one }) => ({
  post: one(posts, {
    fields: [postsAddresses.post_id],
    references: [posts.post_id],
  }),
}));

export const trackedBoardsRelations = relations(trackedBoards, ({ one }) => ({
  board: one(boards, {
    fields: [trackedBoards.board_id],
    references: [boards.board_id],
  }),
  user: one(users, {
    fields: [trackedBoards.telegram_id],
    references: [users.telegram_id],
  }),
}));

export const ignoredBoardsRelations = relations(ignoredBoards, ({ one }) => ({
  board: one(boards, {
    fields: [ignoredBoards.board_id],
    references: [boards.board_id],
  }),
  user: one(users, {
    fields: [ignoredBoards.telegram_id],
    references: [users.telegram_id],
  }),
}));

export const trackedTopicsRelations = relations(trackedTopics, ({ one, many }) => ({
  user: one(users, { fields: [trackedTopics.telegram_id], references: [users.telegram_id] }),
  post: one(posts, {
    fields: [trackedTopics.post_id],
    references: [posts.post_id],
  }),
  trackedUsers: many(trackedTopicsUsers),
}));

export const trackedTopicsUsersRelations = relations(trackedTopicsUsers, ({ one }) => ({
  trackedTopic: one(trackedTopics, {
    fields: [trackedTopicsUsers.telegram_id, trackedTopicsUsers.tracked_topic_id],
    references: [trackedTopics.telegram_id, trackedTopics.topic_id],
  }),
  user: one(users, {
    fields: [trackedTopicsUsers.telegram_id],
    references: [users.telegram_id],
  }),
}));

export const ignoredTopicsRelations = relations(ignoredTopics, ({ one }) => ({
  user: one(users, { fields: [ignoredTopics.telegram_id], references: [users.telegram_id] }),
  post: one(posts, {
    fields: [ignoredTopics.post_id],
    references: [posts.post_id],
  }),
}));

export const trackedPhrasesRelations = relations(trackedPhrases, ({ one }) => ({
  user: one(users, {
    fields: [trackedPhrases.telegram_id],
    references: [users.telegram_id],
  }),
}));

export const trackedUsersRelations = relations(trackedUsers, ({ one }) => ({
  user: one(users, {
    fields: [trackedUsers.telegram_id],
    references: [users.telegram_id],
  }),
}));

export const advancedMatchesRelations = relations(advancedMatches, ({ one, many }) => ({
  user: one(users, {
    fields: [advancedMatches.telegram_id],
    references: [users.telegram_id],
  }),
  authors: many(advancedMatchAuthors),
  boards: many(advancedMatchBoards),
  topics: many(advancedMatchTopics),
}));

export const advancedMatchAuthorsRelations = relations(advancedMatchAuthors, ({ one }) => ({
  advancedMatch: one(advancedMatches, {
    fields: [advancedMatchAuthors.advanced_match_id],
    references: [advancedMatches.id],
  }),
}));

export const advancedMatchBoardsRelations = relations(advancedMatchBoards, ({ one }) => ({
  advancedMatch: one(advancedMatches, {
    fields: [advancedMatchBoards.advanced_match_id],
    references: [advancedMatches.id],
  }),
  board: one(boards, {
    fields: [advancedMatchBoards.board_id],
    references: [boards.board_id],
  }),
}));

export const advancedMatchTopicsRelations = relations(advancedMatchTopics, ({ one }) => ({
  advancedMatch: one(advancedMatches, {
    fields: [advancedMatchTopics.advanced_match_id],
    references: [advancedMatches.id],
  }),
  topic: one(topics, {
    fields: [advancedMatchTopics.topic_id],
    references: [topics.topic_id],
  }),
}));

export const ignoredUsersRelations = relations(ignoredUsers, ({ one }) => ({
  user: one(users, { fields: [ignoredUsers.telegram_id], references: [users.telegram_id] }),
}));
