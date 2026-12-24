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

const MAX_REGEX_CACHE_SIZE = 20_000;
const regexCache = new Map<string, RegExp>();

export function getCachedRegex(pattern: string, flags = 'i'): RegExp {
  const key = `${flags}:${pattern}`;
  const cached = regexCache.get(key);
  if (cached) return cached;

  if (regexCache.size >= MAX_REGEX_CACHE_SIZE) {
    regexCache.clear();
  }

  const compiled = new RegExp(pattern, flags);
  regexCache.set(key, compiled);
  return compiled;
}

export const escapeUsername = (text: string): string =>
  text.replace(/([.*+?^${}()|[\]\\<>])/g, '\\$1');

export function createMentionRegex(username: string): RegExp {
  return getCachedRegex(`(?<!\\w)${escapeUsername(username)}(?!\\w)`, 'i');
}

export interface PreparedPostMentionContent {
  quoteHeaderText: string;
  quoteHeaderLower: string;
  directQuoteHeaderText: string;
  directQuoteHeaderLower: string;
  contentWithoutQuoteHeaders: string;
  contentWithoutQuoteHeadersLower: string;
}

export interface NotificationIgnoreIndex {
  ignoredUsersByKey: Set<string>;
  ignoredTopicsByKey: Set<string>;
  ignoredBoardsByKey: Set<string>;
}

export interface NotificationIgnorePolicy {
  checkIgnoredAuthor?: boolean;
  checkIgnoredTopic?: boolean;
  checkIgnoredBoard?: boolean;
}

const emptyNotificationIgnoreIndex: NotificationIgnoreIndex = {
  ignoredUsersByKey: new Set(),
  ignoredTopicsByKey: new Set(),
  ignoredBoardsByKey: new Set(),
};

export function createNotificationIgnoreIndex(
  ignoredUsers: IgnoredUser[] = [],
  ignoredTopics: IgnoredTopic[] = [],
  ignoredBoards: IgnoredBoard[] = [],
): NotificationIgnoreIndex {
  const ignoredUsersByKey = new Set(
    ignoredUsers.map((row) => `${row.username.trim().toLowerCase()}:${row.telegram_id}`),
  );
  const ignoredTopicsByKey = new Set(
    ignoredTopics.map((row) => `${row.topic_id}:${row.telegram_id}`),
  );
  const ignoredBoardsByKey = new Set<string>();
  ignoredBoards.forEach((ignoredBoard) => {
    ignoredBoardsByKey.add(`${ignoredBoard.board_id}:${ignoredBoard.telegram_id}`);
  });

  return {
    ignoredUsersByKey,
    ignoredTopicsByKey,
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

  const contentWithoutQuoteHeaders = post$.root().text();

  return {
    quoteHeaderText,
    quoteHeaderLower: quoteHeaderText.toLowerCase(),
    directQuoteHeaderText,
    directQuoteHeaderLower: directQuoteHeaderText.toLowerCase(),
    contentWithoutQuoteHeaders,
    contentWithoutQuoteHeadersLower: contentWithoutQuoteHeaders.toLowerCase(),
  };
}

export function getIgnoreFlags(post: Post, user: User, index: NotificationIgnoreIndex) {
  const author = post.author.toLowerCase();
  return {
    isSameUsername: Boolean(user.username) && author === user.username?.toLowerCase(),
    isSameUid: Boolean(user.user_id) && post.author_uid === user.user_id,
    isUserBlocked: user.blocked,
    isAuthorIgnored: index.ignoredUsersByKey.has(`${author}:${user.telegram_id}`),
    isTopicIgnored: index.ignoredTopicsByKey.has(`${post.topic_id}:${user.telegram_id}`),
    isBoardIgnored: index.ignoredBoardsByKey.has(`${post.board_id}:${user.telegram_id}`),
  };
}
export function shouldNotifyUserWithIndex(
  post: Post,
  user: User,
  index: NotificationIgnoreIndex = emptyNotificationIgnoreIndex,
  policy: NotificationIgnorePolicy = {},
) {
  const flags = getIgnoreFlags(post, user, index);
  return !(
    flags.isSameUsername ||
    flags.isSameUid ||
    flags.isUserBlocked ||
    (policy.checkIgnoredAuthor !== false && flags.isAuthorIgnored) ||
    (policy.checkIgnoredTopic !== false && flags.isTopicIgnored) ||
    (policy.checkIgnoredBoard !== false && flags.isBoardIgnored)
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

  const usernameLower = user.username.toLowerCase();
  const escaped = escapeUsername(user.username);
  const quoteText = ignoreNestedQuotes
    ? preparedContent.directQuoteHeaderText
    : preparedContent.quoteHeaderText;
  const quoteLower = ignoreNestedQuotes
    ? preparedContent.directQuoteHeaderLower
    : preparedContent.quoteHeaderLower;

  if (
    quoteLower.includes(`quote from: ${usernameLower} on`) &&
    getCachedRegex(`Quote from: ${escaped} on`, 'i').test(quoteText)
  ) {
    return { isMentioned: true, mentionType: 'quoted_mention' };
  }

  const bodyText = preparedContent.contentWithoutQuoteHeaders;
  const bodyLower = preparedContent.contentWithoutQuoteHeadersLower;

  if (
    bodyLower.includes(`@${usernameLower}`) &&
    getCachedRegex(`@${escaped}(?!\\w)`, 'i').test(bodyText)
  ) {
    return { isMentioned: true, mentionType: 'direct_mention' };
  }

  if (
    !onlyDirectAndQuote &&
    bodyLower.includes(usernameLower) &&
    createMentionRegex(user.username).test(bodyText)
  ) {
    return { isMentioned: true, mentionType: 'username' };
  }

  if (user.alternative_usernames?.length) {
    for (const altUsername of user.alternative_usernames) {
      const trimmed = altUsername.trim();
      if (!trimmed) continue;
      if (bodyLower.includes(trimmed.toLowerCase()) && createMentionRegex(trimmed).test(bodyText)) {
        return { isMentioned: true, mentionType: 'alternative_username' };
      }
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
