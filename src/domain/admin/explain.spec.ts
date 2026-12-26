import { describe, expect, test } from 'bun:test';

import { NotificationType } from '##/domain/notifications/notifications';
import type { Merit, Post, Topic, User } from '##/platform/db/types';

import { evaluateMeritsForUser } from './explain-merit';
import { evaluatePostForUser, type ExplainEvaluationInput } from './explain-post';

function makePost(overrides: Partial<Post> = {}): Post {
  const date = new Date('2026-12-24T12:00:00.000Z');
  return {
    id: 'post-uuid-1',
    last_seen_at: null,
    last_seen_key: null,
    last_edit_date: null,
    deleted_at: null,
    search_revision: 0,
    post_id: 1001,
    topic_id: 500,
    title: 'Test Topic Title',
    author: 'Alice',
    author_uid: 111,
    content: 'Hello @Bob check this out!',
    date,
    checked: true,
    archive: false,
    created_at: new Date(date.getTime() + 10_000),
    updated_at: new Date(date.getTime() + 10_000),
    board_id: 1,
    ...overrides,
  };
}

function makeTopic(overrides: Partial<Topic> = {}): Topic {
  return {
    id: 'topic-uuid-1',
    topic_id: 500,
    post_id: 999,
    created_at: new Date('2026-12-24T11:00:00.000Z'),
    updated_at: new Date('2026-12-24T11:00:00.000Z'),
    notification_pending: false,
    ...overrides,
  };
}

function makeUser(overrides: Partial<User> = {}): User {
  return {
    id: 'user-uuid-1',
    user_id: 222,
    username: 'Bob',
    alternative_usernames: [],
    telegram_id: '9001',
    enable_mentions: true,
    enable_merits: true,
    blocked: false,
    created_at: new Date('2026-01-01T00:00:00.000Z'),
    updated_at: new Date('2026-01-01T00:00:00.000Z'),
    enable_modlogs: false,
    is_group: false,
    enable_auto_track_topics: false,
    enable_only_direct_mentions: false,
    enable_ignore_nested_quotes: false,
    enable_new_notifications: false,
    enable_topics: false,
    post_length: 150,
    min_tracked_board_posts: 1,
    ...overrides,
  };
}

function makeInput(overrides: Partial<ExplainEvaluationInput> = {}): ExplainEvaluationInput {
  const post = overrides.post ?? makePost();
  const user = overrides.user ?? makeUser();
  return {
    post,
    topic: makeTopic(),
    versions: [],
    boardName: 'Bitcoin Discussion',
    user,
    ignoredUsers: [],
    ignoredTopics: [],
    ignoredBoards: [],
    trackedTopic: null,
    trackedTopicUsers: [],
    trackedUser: null,
    trackedBoard: null,
    trackedBoardChecks: null,
    trackedPhrases: [],
    advancedMatches: [],
    delivery: {
      dedupeKey: `post-${user.telegram_id}-${post.post_id}`,
      notification: null,
      outbox: null,
      bullmqJob: null,
    },
    ...overrides,
  };
}

describe('evaluatePostForUser', () => {
  test('uses the user board threshold inclusively for topic openers', () => {
    const input = makeInput({
      user: makeUser({ min_tracked_board_posts: 12 }),
      topic: makeTopic({ post_id: 1001 }),
      trackedBoard: {
        id: 'board',
        board_id: 1,
        telegram_id: '9001',
        created_at: new Date(),
        updated_at: new Date(),
      },
      trackedBoardChecks: {
        authorTotalPosts: 11,
        authorDuplicateTitle: false,
        isPotentialSpam: false,
        isTopicMoved: false,
      },
    });
    const board = () =>
      evaluatePostForUser(input).matchers.find((m) => m.type === NotificationType.TRACKED_BOARD);
    expect(board()?.status).toBe('suppressed');
    expect(board()?.reasons.join(' ')).toContain('minPosts=12');
    input.trackedBoardChecks.authorTotalPosts = 12;
    expect(board()?.status).toBe('would_notify');
  });

  test('returns delivered verdict when notification receipt exists and notes priority diff', () => {
    const result = evaluatePostForUser(
      makeInput({
        delivery: {
          dedupeKey: 'post-9001-1001',
          notification: {
            id: 'n-1',
            type: NotificationType.TRACKED_TOPIC,
            dedupe_key: 'post-9001-1001',
            metadata: { post_id: 1001 },
            created_at: '2026-12-24T12:00:20.000Z',
          },
          outbox: null,
          bullmqJob: null,
        },
      }),
    );

    expect(result.verdict.status).toBe('delivered');
    expect(result.priority.winner).toBe(NotificationType.POST_MENTION);
    expect(result.verdict.likelyCauses.join(' ')).toContain('post_mention');
  });

  test('detects unconfirmed delivery when failed BullMQ job has sending progress', () => {
    const result = evaluatePostForUser(
      makeInput({
        delivery: {
          dedupeKey: 'post-9001-1001',
          notification: null,
          outbox: null,
          bullmqJob: {
            id: 'post-9001-1001',
            name: 'sendMentionNotification',
            state: 'failed',
            attemptsMade: 1,
            maxAttempts: 5,
            progress: { state: 'sending' },
            failedReason: 'Unconfirmed Telegram delivery. Verify before resending.',
            stacktrace: [],
            timestamp: Date.now(),
            processedOn: Date.now(),
            finishedOn: Date.now(),
          },
        },
      }),
    );

    expect(result.verdict.status).toBe('unconfirmed_delivery');
  });

  test('detects failed BullMQ job and pending outbox row', () => {
    const failed = evaluatePostForUser(
      makeInput({
        delivery: {
          dedupeKey: 'post-9001-1001',
          notification: null,
          outbox: null,
          bullmqJob: {
            id: 'post-9001-1001',
            name: 'sendMentionNotification',
            state: 'failed',
            attemptsMade: 5,
            maxAttempts: 5,
            progress: 0,
            failedReason: '502 Bad Gateway',
            stacktrace: [],
            timestamp: Date.now(),
            processedOn: Date.now(),
            finishedOn: Date.now(),
          },
        },
      }),
    );
    expect(failed.verdict.status).toBe('failed');
    expect(failed.verdict.summary).toContain('502 Bad Gateway');

    const queued = evaluatePostForUser(
      makeInput({
        delivery: {
          dedupeKey: 'post-9001-1001',
          notification: null,
          outbox: {
            job_id: 'post-9001-1001',
            recipe: 'sendMentionNotification',
            created_at: '2026-12-24T12:00:15.000Z',
          },
          bullmqJob: null,
        },
      }),
    );
    expect(queued.verdict.status).toBe('queued');
  });

  test('suppresses blocked user', () => {
    const result = evaluatePostForUser(
      makeInput({
        user: makeUser({ blocked: true }),
      }),
    );
    expect(result.verdict.status).toBe('suppressed');
    expect(result.ignores.isUserBlocked).toBe(true);
    expect(result.matchers.find((m) => m.type === NotificationType.POST_MENTION)?.status).toBe(
      'suppressed',
    );
  });

  test('explains enable_only_direct_mentions and enable_ignore_nested_quotes suppression', () => {
    const directOnly = evaluatePostForUser(
      makeInput({
        post: makePost({ content: 'Hey Bob, thoughts?' }),
        user: makeUser({ enable_only_direct_mentions: true }),
      }),
    );
    expect(directOnly.verdict.status).toBe('suppressed');
    expect(directOnly.verdict.likelyCauses.join(' ')).toContain('enable_only_direct_mentions');

    const nestedQuote = evaluatePostForUser(
      makeInput({
        post: makePost({
          content:
            '<div class="quoteheader">Quote from: Carol</div><div class="quote"><div class="quoteheader">Quote from: Bob on Today</div><div class="quote">hi</div></div>',
        }),
        user: makeUser({ enable_ignore_nested_quotes: true }),
      }),
    );
    expect(nestedQuote.verdict.status).toBe('suppressed');
    expect(nestedQuote.verdict.likelyCauses.join(' ')).toContain('enable_ignore_nested_quotes');
  });

  test('handles ignores and tracked_topic/tracked_user ignore-bypass rules', () => {
    const result = evaluatePostForUser(
      makeInput({
        post: makePost({ content: 'Nothing special here' }),
        ignoredUsers: [
          {
            id: 'iu-1',
            username: 'Alice',
            telegram_id: '9001',
            created_at: new Date(),
            updated_at: new Date(),
          },
        ],
        ignoredTopics: [
          {
            id: 'it-1',
            topic_id: 500,
            post_id: 999,
            telegram_id: '9001',
            created_at: new Date(),
            updated_at: new Date(),
          },
        ],
        ignoredBoards: [
          {
            id: 'ib-1',
            board_id: 1,
            telegram_id: '9001',
            created_at: new Date(),
            updated_at: new Date(),
          },
        ],
        trackedUser: {
          id: 'tu-1',
          telegram_id: '9001',
          username: 'alice',
          only_topics: false,
          created_at: new Date(),
          updated_at: new Date(),
        },
        trackedTopic: {
          id: 'tt-1',
          topic_id: 500,
          post_id: 999,
          telegram_id: '9001',
          created_at: new Date(),
          updated_at: new Date(),
        },
      }),
    );

    const trackedTopicMatcher = result.matchers.find(
      (m) => m.type === NotificationType.TRACKED_TOPIC,
    );
    const trackedUserMatcher = result.matchers.find(
      (m) => m.type === NotificationType.TRACKED_USER,
    );
    expect(trackedTopicMatcher?.status).toBe('suppressed');
    expect(trackedUserMatcher?.status).toBe('would_notify');
    expect(trackedUserMatcher?.reasons.join(' ')).toContain('bypasses ignored author');
    expect(result.priority.winner).toBe(NotificationType.TRACKED_USER);
  });

  test('explains tracked topic author whitelist and tracked user only_topics', () => {
    const result = evaluatePostForUser(
      makeInput({
        post: makePost({ content: 'Regular reply' }),
        trackedTopic: {
          id: 'tt-1',
          topic_id: 500,
          post_id: 999,
          telegram_id: '9001',
          created_at: new Date(),
          updated_at: new Date(),
        },
        trackedTopicUsers: [
          {
            id: 'ttu-1',
            tracked_topic_id: 500,
            telegram_id: '9001',
            username: 'Satoshi',
            created_at: new Date(),
            updated_at: new Date(),
          },
        ],
        trackedUser: {
          id: 'tu-1',
          telegram_id: '9001',
          username: 'alice',
          only_topics: true,
          created_at: new Date(),
          updated_at: new Date(),
        },
      }),
    );

    const topicMatcher = result.matchers.find((m) => m.type === NotificationType.TRACKED_TOPIC);
    const userMatcher = result.matchers.find((m) => m.type === NotificationType.TRACKED_USER);
    expect(topicMatcher?.status).toBe('suppressed');
    expect(topicMatcher?.reasons.join(' ')).toContain('whitelist');
    expect(userMatcher?.status).toBe('suppressed');
    expect(userMatcher?.reasons.join(' ')).toContain('only_topics=true');
  });

  test('detects tracked phrase and advanced matches, priority dedupe, and >3h scrape lag', () => {
    const date = new Date('2026-12-24T08:00:00.000Z');
    const result = evaluatePostForUser(
      makeInput({
        post: makePost({
          title: 'Bitcoin Hardware Release',
          content: 'Hey @Bob check out hardware wallet news',
          date,
          created_at: new Date(date.getTime() + 4 * 60 * 60 * 1000),
        }),
        trackedPhrases: [
          {
            id: 'tp-1',
            phrase: 'hardware wallet',
            telegram_id: '9001',
            created_at: new Date(),
            updated_at: new Date(),
          },
        ],
        advancedMatches: [
          {
            id: 'am-1',
            telegram_id: '9001',
            name: 'HW rule',
            title_regex: 'Hardware',
            content_regex: 'wallet',
            only_topics: false,
            authors: [{ author: 'Alice' }],
            boards: [{ board_id: 1 }],
            topics: [{ topic_id: 500 }],
          },
          {
            id: 'am-2',
            telegram_id: '9001',
            name: 'Non-matching board',
            title_regex: null,
            content_regex: null,
            only_topics: false,
            authors: [],
            boards: [{ board_id: 99 }],
            topics: [],
          },
        ],
      }),
    );

    expect(result.verdict.status).toBe('would_notify_not_sent');
    expect(result.priority.winner).toBe(NotificationType.POST_MENTION);
    expect(result.ingestion.exceededThreeHourWindowAtScrape).toBe(true);
    expect(result.verdict.likelyCauses.join(' ')).toContain('>3h');

    const amMatcher = result.matchers.find((m) => m.type === NotificationType.ADVANCED_MATCH);
    expect(amMatcher?.status).toBe('would_notify');
    expect(amMatcher?.reasons.join(' ')).toContain('HW rule');
  });

  test('reports per-rule failures for non-matching advanced rules and suppresses blocked auto-track', () => {
    const noMatch = evaluatePostForUser(
      makeInput({
        post: makePost({ content: 'Nothing special here' }),
        advancedMatches: [
          {
            id: 'am-2',
            telegram_id: '9001',
            name: 'Non-matching board',
            title_regex: null,
            content_regex: null,
            only_topics: false,
            authors: [],
            boards: [{ board_id: 99 }],
            topics: [],
          },
        ],
      }),
    );
    const amMatcher = noMatch.matchers.find((m) => m.type === NotificationType.ADVANCED_MATCH);
    expect(amMatcher?.status).toBe('no_match');
    expect(amMatcher?.reasons.join(' ')).toContain('board_id=1');

    const blockedOp = evaluatePostForUser(
      makeInput({
        post: makePost({ post_id: 999, author: 'Bob', author_uid: 222, content: 'My new topic' }),
        topic: makeTopic({ post_id: 999 }),
        user: makeUser({ blocked: true, enable_auto_track_topics: true }),
      }),
    );
    const autoTrack = blockedOp.matchers.find(
      (m) => m.type === NotificationType.AUTO_TRACK_TOPIC_REQUEST,
    );
    expect(autoTrack?.status).toBe('suppressed');
    expect(autoTrack?.reasons).toEqual(['User is marked blocked']);
  });
});

function makeMerit(overrides: Partial<Merit> = {}): Merit {
  const date = new Date('2026-12-24T12:00:00.000Z');
  return {
    id: 'merit-uuid-1',
    imported: false,
    amount: 4,
    sender: 'satoshi',
    sender_uid: 3,
    receiver: 'Bob',
    receiver_uid: 222,
    date,
    post_id: 1001,
    topic_id: 500,
    checked: true,
    created_at: new Date(date.getTime() + 60_000),
    updated_at: new Date(date.getTime() + 60_000),
    ...overrides,
  };
}

describe('evaluateMeritsForUser', () => {
  test('returns merit_missing when no merits exist', () => {
    const res = evaluateMeritsForUser({
      user: makeUser({ enable_merits: true }),
      merits: [],
      deliveriesByMeritId: {},
    });
    expect(res.verdict.status).toBe('merit_missing');
  });

  test('detects delivered, failed, unconfirmed_delivery, and queued merit jobs', () => {
    const user = makeUser({ enable_merits: true });
    const merit = makeMerit();

    const delivered = evaluateMeritsForUser({
      user,
      merits: [merit],
      deliveriesByMeritId: {
        [merit.id]: {
          dedupeKey: `merit-${user.telegram_id}-${merit.id}`,
          notification: {
            id: 'n-1',
            type: NotificationType.MERIT,
            dedupe_key: `merit-${user.telegram_id}-${merit.id}`,
            metadata: { post_id: merit.post_id, merit_id: merit.id },
            created_at: '2026-12-24T12:02:00.000Z',
          },
          outbox: null,
          bullmqJob: null,
        },
      },
    });
    expect(delivered.verdict.status).toBe('delivered');

    const failed = evaluateMeritsForUser({
      user,
      merits: [merit],
      deliveriesByMeritId: {
        [merit.id]: {
          dedupeKey: `merit-${user.telegram_id}-${merit.id}`,
          notification: null,
          outbox: null,
          bullmqJob: {
            id: `merit-${user.telegram_id}-${merit.id}`,
            name: 'sendMeritNotification',
            state: 'failed',
            attemptsMade: 5,
            maxAttempts: 5,
            progress: 0,
            failedReason: 'Telegram 503',
            stacktrace: [],
            timestamp: Date.now(),
            processedOn: Date.now(),
            finishedOn: Date.now(),
          },
        },
      },
    });
    expect(failed.verdict.status).toBe('failed');

    const sending = evaluateMeritsForUser({
      user,
      merits: [merit],
      deliveriesByMeritId: {
        [merit.id]: {
          dedupeKey: `merit-${user.telegram_id}-${merit.id}`,
          notification: null,
          outbox: null,
          bullmqJob: {
            id: `merit-${user.telegram_id}-${merit.id}`,
            name: 'sendMeritNotification',
            state: 'failed',
            attemptsMade: 1,
            maxAttempts: 5,
            progress: { state: 'sending' },
            failedReason: 'Unconfirmed',
            stacktrace: [],
            timestamp: Date.now(),
            processedOn: Date.now(),
            finishedOn: Date.now(),
          },
        },
      },
    });
    expect(sending.verdict.status).toBe('unconfirmed_delivery');

    const queued = evaluateMeritsForUser({
      user,
      merits: [merit],
      deliveriesByMeritId: {
        [merit.id]: {
          dedupeKey: `merit-${user.telegram_id}-${merit.id}`,
          notification: null,
          outbox: {
            job_id: `merit-${user.telegram_id}-${merit.id}`,
            recipe: 'sendMeritNotification',
            created_at: '2026-12-24T12:01:00.000Z',
          },
          bullmqJob: null,
        },
      },
    });
    expect(queued.verdict.status).toBe('queued');
  });

  test('explains suppression, receiver mismatch, and >24h scrape lag', () => {
    const merit = makeMerit();

    expect(
      evaluateMeritsForUser({
        user: makeUser({ enable_merits: false }),
        merits: [merit],
        deliveriesByMeritId: {},
      }).verdict.status,
    ).toBe('suppressed');

    expect(
      evaluateMeritsForUser({
        user: makeUser({ blocked: true, enable_merits: true }),
        merits: [merit],
        deliveriesByMeritId: {},
      }).verdict.status,
    ).toBe('suppressed');

    expect(
      evaluateMeritsForUser({
        user: makeUser({ is_group: true, enable_merits: true }),
        merits: [merit],
        deliveriesByMeritId: {},
      }).verdict.status,
    ).toBe('suppressed');

    expect(
      evaluateMeritsForUser({
        user: makeUser({ user_id: 999, enable_merits: true }),
        merits: [merit],
        deliveriesByMeritId: {},
      }).verdict.status,
    ).toBe('not_matched');

    const stale = makeMerit({
      date: new Date('2026-12-20T00:00:00.000Z'),
      created_at: new Date('2026-12-21T02:00:00.000Z'),
      checked: false,
    });
    const staleRes = evaluateMeritsForUser({
      user: makeUser({ enable_merits: true }),
      merits: [stale],
      deliveriesByMeritId: {},
    });
    expect(staleRes.verdict.status).toBe('would_notify_not_sent');
    expect(staleRes.items[0].merit.exceeded24hWindowAtScrape).toBe(true);
    expect(staleRes.verdict.likelyCauses.join(' ')).toContain('>24h');
  });
});
