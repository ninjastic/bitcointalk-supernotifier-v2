// Deadlines travel with the forum event, including across outbox and worker retries.
const hour = 3600_000;
export const windows = {
  post: 3 * hour,
  simplex: hour / 2,
  topic: 24 * hour,
  merit: 24 * hour,
  moderation: hour,
};
export function fresh(
  kind: keyof typeof windows,
  date: Date | string | null | undefined,
  now = Date.now(),
) {
  if (!date) return false;
  const age = now - new Date(date).getTime();
  return age >= 0 && age < windows[kind];
}

export function telegramFresh(recipe: string | undefined, payload: unknown, now = Date.now()) {
  // Administrative messages and feedback have no forum event.
  if (!recipe || recipe === 'sendApiNotification' || recipe === 'deleteFeedback') return true;
  const event = payload as {
    merit?: { date: Date };
    modLog?: { alert_since: Date };
    topic?: { post: { date: Date } };
    post?: { date: Date };
    isTopic?: boolean;
    advancedMatch?: { only_topics: boolean };
  };
  if (recipe === 'sendMeritNotification') return fresh('merit', event?.merit?.date, now);
  if (recipe === 'sendRemovedTopicNotification' || recipe === 'sendSigBanNotification')
    return fresh('moderation', event?.modLog?.alert_since, now);
  const topic =
    recipe === 'sendTrackedBoardNotification' ||
    recipe === 'sendAutoTrackTopicRequestNotification' ||
    event?.isTopic ||
    event?.advancedMatch?.only_topics;
  return fresh(topic ? 'topic' : 'post', event?.topic?.post?.date ?? event?.post?.date, now);
}
