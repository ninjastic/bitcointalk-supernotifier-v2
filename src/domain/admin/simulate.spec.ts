import { describe, expect, test } from 'bun:test';

import { NotificationType } from '##/domain/notifications/notifications';

import { classifySimulatedRecipients } from './simulate';

describe('classifySimulatedRecipients', () => {
  test('classifies delivered, in_flight (outbox/bullmq), failed, missed, and extra_delivered', () => {
    const result = classifySimulatedRecipients({
      postId: 5000,
      expected: [
        {
          telegram_id: '101',
          username: 'DeliveredUser',
          winningType: NotificationType.POST_MENTION,
          alsoMatchedTypes: [NotificationType.TRACKED_PHRASE],
        },
        {
          telegram_id: '102',
          username: 'OutboxUser',
          winningType: NotificationType.TRACKED_TOPIC,
          alsoMatchedTypes: [],
        },
        {
          telegram_id: '103',
          username: 'WaitingUser',
          winningType: NotificationType.TRACKED_USER,
          alsoMatchedTypes: [],
        },
        {
          telegram_id: '104',
          username: 'FailedUser',
          winningType: NotificationType.ADVANCED_MATCH,
          alsoMatchedTypes: [],
        },
        {
          telegram_id: '105',
          username: 'MissedUser',
          winningType: NotificationType.POST_MENTION,
          alsoMatchedTypes: [],
        },
      ],
      delivered: [
        {
          telegram_id: '101',
          username: 'DeliveredUser',
          type: NotificationType.POST_MENTION,
          created_at: '2026-12-24T12:00:10.000Z',
        },
        {
          telegram_id: '999',
          username: 'ExtraUser',
          type: NotificationType.TRACKED_BOARD,
          created_at: '2026-12-24T12:00:11.000Z',
        },
      ],
      outboxJobIds: new Set(['post-102-5000']),
      bullmqJobsByJobId: new Map([
        ['post-103-5000', { state: 'waiting', failedReason: null }],
        ['post-104-5000', { state: 'failed', failedReason: '502 Bad Gateway' }],
      ]),
    });

    expect(result.summary).toEqual({
      expected: 5,
      delivered: 1,
      inFlight: 2,
      failed: 1,
      missed: 1,
      extraDelivered: 1,
    });

    // Sorted order: missed -> failed -> in_flight -> delivered -> extra_delivered
    expect(result.recipients.map((r) => [r.telegram_id, r.status])).toEqual([
      ['105', 'missed'],
      ['104', 'failed'],
      ['102', 'in_flight'],
      ['103', 'in_flight'],
      ['101', 'delivered'],
      ['999', 'extra_delivered'],
    ]);

    expect(result.recipients.find((r) => r.telegram_id === '102')?.queueState).toBe('outbox');
    expect(result.recipients.find((r) => r.telegram_id === '103')?.queueState).toBe('waiting');
    expect(result.recipients.find((r) => r.telegram_id === '104')?.failedReason).toBe(
      '502 Bad Gateway',
    );
    expect(result.recipients.find((r) => r.telegram_id === '101')?.alsoMatchedTypes).toEqual([
      NotificationType.TRACKED_PHRASE,
    ]);
  });
});
