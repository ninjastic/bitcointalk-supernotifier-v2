import { afterEach, describe, expect, jest, test } from 'bun:test';

import * as users from '##/domain/users/users';
import { ADMIN_TELEGRAM_ID } from '##/platform/config/constants';
import * as feedback from './feedback';

import altCommand from './commands/altCommand';
import type ISession from './types/ISession';
import { hydrateSessionFromUser, isAdmin, isNotModifiedError } from './utils';

afterEach(() => {
  jest.restoreAllMocks();
});

describe('telegram utils', () => {
  test('isNotModifiedError checks description and message case-insensitively', () => {
    expect(isNotModifiedError({ description: 'Bad Request: MESSAGE IS NOT MODIFIED' })).toBe(true);
    expect(isNotModifiedError(new Error('message is not modified'))).toBe(true);
    expect(isNotModifiedError(new Error('other error'))).toBe(false);
    expect(isNotModifiedError(null)).toBe(false);
  });

  test('isAdmin matches ADMIN_TELEGRAM_ID', () => {
    expect(isAdmin({ chat: { id: ADMIN_TELEGRAM_ID } } as never)).toBe(true);
    expect(isAdmin({ chat: { id: ADMIN_TELEGRAM_ID + 1 } } as never)).toBe(false);
  });

  test('hydrateSessionFromUser copies all user fields and isGroup', () => {
    const session = {} as ISession;
    hydrateSessionFromUser(
      session,
      {
        username: 'satoshi',
        user_id: 3,
        enable_mentions: true,
        enable_merits: false,
        enable_modlogs: true,
        enable_auto_track_topics: true,
        enable_only_direct_mentions: false,
        enable_ignore_nested_quotes: true,
        enable_new_notifications: true,
        alternative_usernames: ['hal'],
      } as never,
      true,
    );

    expect(session).toEqual({
      username: 'satoshi',
      userId: 3,
      mentions: true,
      merits: false,
      modlogs: true,
      track_topics: true,
      onlyDirectMentions: false,
      ignoreNestedQuotes: true,
      newNotifications: true,
      alternative_usernames: ['hal'],
      isGroup: true,
    });
  });
});

describe('altCommand', () => {
  function makeCtx(value: string) {
    const reply = jest.fn(async () => ({}));
    return {
      match: [`/alt ${value}`, value],
      msg: { chat: { id: 701 } },
      session: { alternative_usernames: ['existing'] } as ISession,
      reply,
    };
  }

  test('validates empty and invalid forum usernames without calling DB', async () => {
    const tempReply = jest.spyOn(feedback, 'replyTemporarily').mockResolvedValue();
    const addSpy = jest.spyOn(users, 'addUserAlternativeUsername');

    await altCommand(makeCtx('   ') as never);
    await altCommand(makeCtx('https://bitcointalk.org/index.php?action=profile;u=1') as never);

    expect(addSpy).not.toHaveBeenCalled();
    expect(tempReply).toHaveBeenCalledTimes(2);
  });

  test('handles not_found, already_exists, limit_reached, and created statuses', async () => {
    const tempReply = jest.spyOn(feedback, 'replyTemporarily').mockResolvedValue();
    const addSpy = jest
      .spyOn(users, 'addUserAlternativeUsername')
      .mockResolvedValueOnce({ status: 'not_found', usernames: [] })
      .mockResolvedValueOnce({ status: 'already_exists', usernames: ['existing'] })
      .mockResolvedValueOnce({
        status: 'limit_reached',
        usernames: ['u1', 'u2', 'u3', 'u4', 'u5'],
      })
      .mockResolvedValueOnce({ status: 'created', usernames: ['existing', 'new<alt>'] });

    const notFoundCtx = makeCtx('alice');
    await altCommand(notFoundCtx as never);
    expect(notFoundCtx.session.alternative_usernames).toEqual(['existing']);

    const existsCtx = makeCtx('existing');
    await altCommand(existsCtx as never);
    expect(existsCtx.session.alternative_usernames).toEqual(['existing']);

    const limitCtx = makeCtx('sixth');
    await altCommand(limitCtx as never);
    expect(limitCtx.session.alternative_usernames).toEqual(['u1', 'u2', 'u3', 'u4', 'u5']);

    const createdCtx = makeCtx('new<alt>');
    await altCommand(createdCtx as never);
    expect(createdCtx.session.alternative_usernames).toEqual(['existing', 'new<alt>']);
    expect(createdCtx.reply).toHaveBeenCalledWith(
      'Done! Added alternative username: <b>new&lt;alt&gt;</b>',
      { parse_mode: 'HTML' },
    );
    expect(tempReply).toHaveBeenCalledTimes(3);
    expect(addSpy).toHaveBeenCalledTimes(4);
  });
});
