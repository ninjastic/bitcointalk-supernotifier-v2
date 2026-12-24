import { describe, expect, test } from 'bun:test';

import type { Post, User } from '##/platform/db/types';

import {
  createMentionRegex,
  createNotificationIgnoreIndex,
  isUserMentionedInPreparedContent,
  preparePostMentionContent,
  shouldNotifyUserWithIndex,
} from './utils';

describe('forum mention matching', () => {
  test('direct mentions require a word boundary after the username', () => {
    const alice = { username: 'Alice' };

    expect(
      isUserMentionedInPreparedContent(preparePostMentionContent('Hi @AliceB'), alice, true),
    ).toEqual({ isMentioned: false, mentionType: null });

    expect(
      isUserMentionedInPreparedContent(preparePostMentionContent('Hi @Alice!'), alice, true),
    ).toEqual({ isMentioned: true, mentionType: 'direct_mention' });

    expect(
      isUserMentionedInPreparedContent(preparePostMentionContent('Hi @alice'), alice, true),
    ).toEqual({ isMentioned: true, mentionType: 'direct_mention' });
  });

  test('handles quotes, nested quotes, plain mentions, aliases, regex chars, and repeated calls', () => {
    const nestedQuote =
      '<div class="quote"><div class="quoteheader">Quote from: Alice on Today</div>nested</div>' +
      '<div class="quoteheader">Quote from: Bob on Today</div>Reply';
    const preparedNested = preparePostMentionContent(nestedQuote);

    expect(
      isUserMentionedInPreparedContent(preparedNested, { username: 'Alice' }, true, true),
    ).toEqual({ isMentioned: false, mentionType: null });
    expect(
      isUserMentionedInPreparedContent(preparedNested, { username: 'Alice' }, true, false),
    ).toEqual({ isMentioned: true, mentionType: 'quoted_mention' });
    expect(
      isUserMentionedInPreparedContent(preparedNested, { username: 'Bob' }, true, true),
    ).toEqual({
      isMentioned: true,
      mentionType: 'quoted_mention',
    });

    const special = { username: 'a.b+c[1]', alternative_usernames: ['  alt_name  '] };
    const preparedSpecial = preparePostMentionContent('ping a.b+c[1] and alt_name');
    expect(isUserMentionedInPreparedContent(preparedSpecial, special, false)).toEqual({
      isMentioned: true,
      mentionType: 'username',
    });
    expect(isUserMentionedInPreparedContent(preparedSpecial, special, true)).toEqual({
      isMentioned: true,
      mentionType: 'alternative_username',
    });

    const re = createMentionRegex('Alice');
    expect(re.global).toBe(false);
    expect(re.test('Alice')).toBe(true);
    expect(re.test('Alice')).toBe(true);
  });
});

describe('shouldNotifyUserWithIndex', () => {
  const post = {
    author: 'MutedAuthor',
    author_uid: 99,
    topic_id: 50,
    board_id: 7,
  } as Post;
  const user = {
    telegram_id: '10',
    username: 'Reader',
    user_id: 1,
    blocked: false,
  } as User;

  const ignoreIndex = createNotificationIgnoreIndex(
    [
      {
        id: '1',
        username: 'mutedauthor',
        telegram_id: '10',
        created_at: new Date(),
        updated_at: new Date(),
      },
    ],
    [
      {
        id: '2',
        topic_id: 50,
        post_id: 100,
        telegram_id: '10',
        created_at: new Date(),
        updated_at: new Date(),
      },
    ],
    [{ id: '3', board_id: 7, telegram_id: '10', created_at: new Date(), updated_at: new Date() }],
  );

  test('enforces author, topic, and board ignores by default', () => {
    expect(shouldNotifyUserWithIndex(post, user, ignoreIndex)).toBe(false);
  });

  test('honors partial ignore policy overrides', () => {
    expect(
      shouldNotifyUserWithIndex(post, user, ignoreIndex, {
        checkIgnoredAuthor: true,
        checkIgnoredTopic: false,
        checkIgnoredBoard: false,
      }),
    ).toBe(false);

    expect(
      shouldNotifyUserWithIndex(post, user, ignoreIndex, {
        checkIgnoredAuthor: false,
        checkIgnoredTopic: false,
        checkIgnoredBoard: false,
      }),
    ).toBe(true);
  });
});
