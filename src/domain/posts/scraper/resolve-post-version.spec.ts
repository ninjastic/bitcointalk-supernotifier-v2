import { expect, mock, test } from 'bun:test';

import type { ParsedPost } from './parse-post-html';
import { resolvePostVersion } from './resolve-post-version';

type Scrape = Parameters<typeof resolvePostVersion>[1];

const target = 66976618;
const topic = 5203763;
const saved = async () => ({ topic_id: topic });
const noSavedTopic = async () => undefined;

function page(ids: number[], topicId = topic): ParsedPost {
  const pagePosts = ids.map((post_id) => ({
    post_id,
    topic_id: topicId,
    title: 'Reply',
    content: 'Text',
    author: 'User',
    author_uid: 1,
    date: new Date(),
    boards: [],
    notified_to: [],
    edited: null,
  }));
  return {
    success: !!ids.length,
    failedReason: ids.length ? null : 'Topic not found',
    post: pagePosts.find((p) => p.post_id === target) ?? null,
    pagePosts,
  };
}

test('uses the saved topic directly for live and missing replies', async () => {
  for (const ids of [[target], [66576183, 67460692]]) {
    const scrape = mock<Scrape>(async () => page(ids));
    const result = await resolvePostVersion(target, scrape, saved);
    expect(result.post?.post_id).toBe(ids.includes(target) ? target : undefined);
    expect(scrape.mock.calls).toEqual([[target, topic]]);
  }
});

test('uses the wildcard only without a saved topic and cannot infer deletion from it', async () => {
  const scrape = mock<Scrape>(async () => page([target]));
  const result = await resolvePostVersion(target, scrape, noSavedTopic);
  expect(result.post?.post_id).toBe(target);
  expect(scrape.mock.calls).toEqual([[target, undefined]]);
  await expect(
    resolvePostVersion(target, async () => page([66576183]), noSavedTopic),
  ).rejects.toThrow('Inconclusive rescrape');
});

test('an explicit inaccessible response applies to the entire known topic', async () => {
  const missing = async () => page([]);
  expect((await resolvePostVersion(target, missing, saved)).inaccessibleTopicId).toBe(topic);
  expect((await resolvePostVersion(target, missing, noSavedTopic, topic)).inaccessibleTopicId).toBe(
    topic,
  );
  await expect(resolvePostVersion(target, missing, noSavedTopic)).rejects.toThrow('Inconclusive');
});

test('empty, malformed and unrelated pages remain inconclusive', async () => {
  for (const fallback of [
    { ...page([]), success: true, failedReason: null },
    { ...page([]), failedReason: 'Unexpected layout' },
    page([66576183, 67460692], 123),
  ]) {
    await expect(
      resolvePostVersion(target, async (_, id) => (id ? fallback : page([])), saved),
    ).rejects.toThrow('Inconclusive rescrape');
  }
});

test('a missing reply on a one-sided topic page needs no adjacent lookup', async () => {
  for (const ids of [[67136711], [66972095]]) {
    const scrape = mock(async (_id: number, topicId?: number) =>
      topicId === 5574043 ? page(ids, topicId) : page([]),
    );
    const result = await resolvePostVersion(66976897, scrape, async () => ({ topic_id: 5574043 }));
    expect(result.post).toBeNull();
    expect(scrape.mock.calls).toEqual([[66976897, 5574043]]);
  }
});

test('scheduled topic skips the database lookup for live and missing posts', async () => {
  const lookup = mock(saved);
  for (const ids of [[target], [66576183]]) {
    const scrape = mock<Scrape>(async () => page(ids));
    const result = await resolvePostVersion(target, scrape, lookup, topic);
    expect(result.post?.post_id).toBe(ids.includes(target) ? target : undefined);
    expect(scrape.mock.calls).toEqual([[target, topic]]);
  }
  expect(lookup).not.toHaveBeenCalled();
});
