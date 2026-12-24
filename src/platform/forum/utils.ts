import type { IgnoredBoard, IgnoredTopic, IgnoredUser, Post, User } from '##/platform/db/types';
import type { MentionType } from '##/platform/queues/types';

import bs58 from 'bs58';
import type { CheerioAPI } from 'cheerio';
import { load } from 'cheerio';
import { isValid, sub } from 'date-fns';
import JSsha from 'jssha';

import logger from '##/platform/logger';

export type { CensorJsonType } from './censor-cache';
export { getCensorJSON, invalidateCensorJSONCache } from './censor-cache';

function sha256(str: string): string {
  const inst = new JSsha('SHA-256', 'HEX');
  inst.update(str);
  return inst.getHash('HEX');
}

export function validateTronAddress(addressBase58Check: string): boolean {
  try {
    if (typeof addressBase58Check !== 'string' || addressBase58Check.length !== 34) return false;
    const bytes = Buffer.from(Array.from(bs58.decode(addressBase58Check)));
    const checkSum = Buffer.from(Array.from(bytes.subarray(bytes.length - 4))).toString('hex');
    const addressWithoutCheckSum = Buffer.from(
      Array.from(bytes.subarray(0, bytes.length - 4)),
    ).toString('hex');
    const doubleHash = sha256(sha256(addressWithoutCheckSum));
    const expectedCheckSum = doubleHash.slice(0, 8);
    return expectedCheckSum === checkSum;
  } catch (error) {
    return false;
  }
}

export async function queueRepeatableFunction(
  fn: () => Promise<unknown>,
  ms: number,
): Promise<void> {
  try {
    await fn();
  } catch (error) {
    logger.error(error, `[${fn.name}] queueRepeatableFunction error`);
  } finally {
    setTimeout(async () => queueRepeatableFunction(fn, ms), ms);
  }
}

export const escapeUsername = (text: string): string =>
  text.replace(/([.*+?^${}()|[\]\\<>])/g, '\\$1');

export function createMentionRegex(username: string): RegExp {
  return new RegExp(`(?<!\\w)${escapeUsername(username)}(?!\\w)`, 'gi');
}

export interface PreparedPostMentionContent {
  quoteHeaderText: string;
  directQuoteHeaderText: string;
  contentWithoutQuoteHeaders: string;
}

export interface NotificationIgnoreIndex {
  ignoredUsersByAuthor: Map<string, Set<string>>;
  ignoredTopicsByTopicId: Map<number, Set<string>>;
  ignoredBoardsByKey: Set<string>;
}

const emptyNotificationIgnoreIndex: NotificationIgnoreIndex = {
  ignoredUsersByAuthor: new Map(),
  ignoredTopicsByTopicId: new Map(),
  ignoredBoardsByKey: new Set(),
};

function appendToSetMap<T>(map: Map<T, Set<string>>, key: T, value: string): void {
  const current = map.get(key) ?? new Set<string>();
  current.add(value);
  map.set(key, current);
}

export function createNotificationIgnoreIndex(
  ignoredUsers: IgnoredUser[] = [],
  ignoredTopics: IgnoredTopic[] = [],
  ignoredBoards: IgnoredBoard[] = [],
): NotificationIgnoreIndex {
  const ignoredUsersByAuthor = new Map<string, Set<string>>();
  const ignoredTopicsByTopicId = new Map<number, Set<string>>();
  const ignoredBoardsByKey = new Set<string>();

  ignoredUsers.forEach((ignoredUser) => {
    const username = ignoredUser.username?.toLowerCase();
    if (!username) return;

    ignoredUser.ignoring.forEach((telegramId) =>
      appendToSetMap(ignoredUsersByAuthor, username, telegramId),
    );
  });

  ignoredTopics.forEach((ignoredTopic) => {
    ignoredTopic.ignoring.forEach((telegramId) =>
      appendToSetMap(ignoredTopicsByTopicId, ignoredTopic.topic_id, telegramId),
    );
  });

  ignoredBoards.forEach((ignoredBoard) => {
    ignoredBoardsByKey.add(`${ignoredBoard.board_id}:${ignoredBoard.telegram_id}`);
  });

  return {
    ignoredUsersByAuthor,
    ignoredTopicsByTopicId,
    ignoredBoardsByKey,
  };
}

export function preparePostMentionContent(content: string): PreparedPostMentionContent {
  const post$ = load(content);

  post$('br').replaceWith('\n');
  post$('div, p').each((_, el) => {
    post$(el).prepend('\n').append('\n');
  });

  const quoteHeaderText = post$('div.quoteheader').text();
  const directQuoteHeaderText = post$('div.quoteheader:not(.quote *)').text();

  post$('div.quoteheader').remove();

  return {
    quoteHeaderText,
    directQuoteHeaderText,
    contentWithoutQuoteHeaders: post$.root().text(),
  };
}

export function shouldNotifyUser(
  post: Post,
  user: User,
  ignoredUsers: IgnoredUser[] = [],
  ignoredTopics: IgnoredTopic[] = [],
  ignoredBoards: IgnoredBoard[] = [],
): boolean {
  const isSameUsername = user.username && post.author.toLowerCase() === user.username.toLowerCase();
  const isSameUid = user.user_id && post.author_uid === user.user_id;
  const isUserBlocked = user.blocked;
  const isAuthorIgnored = ignoredUsers
    .find((ignoredUser) => ignoredUser.username.toLowerCase() === post.author.toLowerCase())
    ?.ignoring.includes(user.telegram_id);
  const isTopicIgnored = ignoredTopics
    .find((ignoredTopic) => ignoredTopic.topic_id === post.topic_id)
    ?.ignoring.includes(user.telegram_id);
  const isBoardIgnored = ignoredBoards.find(
    (ignoredBoard) =>
      ignoredBoard.board_id === post.board_id && ignoredBoard.telegram_id === user.telegram_id,
  );

  return !(
    isSameUsername ||
    isSameUid ||
    isAuthorIgnored ||
    isTopicIgnored ||
    isUserBlocked ||
    isBoardIgnored
  );
}

export function shouldNotifyUserWithIndex(
  post: Post,
  user: User,
  ignoreIndex: NotificationIgnoreIndex = emptyNotificationIgnoreIndex,
): boolean {
  const isSameUsername = user.username && post.author.toLowerCase() === user.username.toLowerCase();
  const isSameUid = user.user_id && post.author_uid === user.user_id;
  const isUserBlocked = user.blocked;
  const isAuthorIgnored = ignoreIndex.ignoredUsersByAuthor
    .get(post.author.toLowerCase())
    ?.has(user.telegram_id);
  const isTopicIgnored = ignoreIndex.ignoredTopicsByTopicId
    .get(post.topic_id)
    ?.has(user.telegram_id);
  const isBoardIgnored = ignoreIndex.ignoredBoardsByKey.has(`${post.board_id}:${user.telegram_id}`);

  return !(
    isSameUsername ||
    isSameUid ||
    isAuthorIgnored ||
    isTopicIgnored ||
    isUserBlocked ||
    isBoardIgnored
  );
}

export function isUserMentionedInPreparedContent(
  preparedContent: PreparedPostMentionContent,
  user: { username?: string; alternative_usernames?: string[] },
  onlyDirectAndQuote?: boolean,
  ignoreNestedQuotes?: boolean,
): {
  isMentioned: boolean;
  mentionType: MentionType | null;
} {
  if (!user.username) return { isMentioned: false, mentionType: null };

  const regexList: Array<{
    expression: RegExp;
    mentionType: MentionType;
  }> = [];

  const quoteRegex = new RegExp(`Quote from: ${escapeUsername(user.username)} on`, 'gi');
  regexList.push({ expression: quoteRegex, mentionType: 'quoted_mention' });

  const directMentionRegex = new RegExp(`@${escapeUsername(user.username)}`, 'gi');
  regexList.push({ expression: directMentionRegex, mentionType: 'direct_mention' });

  if (!onlyDirectAndQuote) {
    const usernameRegex = createMentionRegex(user.username);
    regexList.push({ expression: usernameRegex, mentionType: 'username' });
  }

  if (user.alternative_usernames?.length) {
    for (const altUsername of user.alternative_usernames) {
      const trimmed = altUsername.trim();
      if (!trimmed) continue;
      const altUsernameRegex = createMentionRegex(trimmed);
      regexList.push({ expression: altUsernameRegex, mentionType: 'alternative_username' });
    }
  }

  for (const regex of regexList) {
    const textToSearch =
      regex.mentionType === 'quoted_mention'
        ? ignoreNestedQuotes
          ? preparedContent.directQuoteHeaderText
          : preparedContent.quoteHeaderText
        : preparedContent.contentWithoutQuoteHeaders;

    if (textToSearch.match(regex.expression)) {
      return { isMentioned: true, mentionType: regex.mentionType };
    }
  }

  return { isMentioned: false, mentionType: null };
}

export function isUserMentionedInPost(
  content: string,
  user: { username?: string; alternative_usernames?: string[] },
  onlyDirectAndQuote?: boolean,
  ignoreNestedQuotes?: boolean,
): {
  isMentioned: boolean;
  mentionType: MentionType | null;
} {
  return isUserMentionedInPreparedContent(
    preparePostMentionContent(content),
    user,
    onlyDirectAndQuote,
    ignoreNestedQuotes,
  );
}

export function isValidPostgresInt(num: number): boolean {
  const INT_MIN = -2147483648;
  const INT_MAX = 2147483647;

  if (typeof num !== 'number' || !Number.isInteger(num)) {
    return false;
  }

  return num >= INT_MIN && num <= INT_MAX;
}

export function isAprilFools(): boolean {
  const currentDate = new Date();
  return currentDate.getDate() === 1 && currentDate.getMonth() === 3;
}

export function extractForumDate($: CheerioAPI): Date | undefined {
  const primaryDateText = $(
    'body > div.tborder > table:nth-child(2) > tbody > tr:nth-child(1) > td:nth-child(2) > span',
  )
    .first()
    .text();
  const fallbackDateText = $(
    'body > div.tborder > table:nth-child(2) > tbody > tr:nth-child(1) > td.titlebg2 > span.smalltext',
  )
    .first()
    .text();
  const dateString = (primaryDateText || fallbackDateText).trim();

  if (!dateString) {
    return undefined;
  }

  const parsed = sub(new Date(dateString), { minutes: new Date().getTimezoneOffset() });
  return isValid(parsed) ? parsed : undefined;
}
