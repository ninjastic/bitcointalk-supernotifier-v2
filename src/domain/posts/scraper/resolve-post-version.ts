import type { ParsedPost } from './parse-post-html';

export async function resolvePostVersion(
  postId: number,
  scrape: (postId: number, topicId?: number) => Promise<ParsedPost>,
  findSaved: (postId: number) => Promise<{ topic_id: number } | undefined>,
  scheduledTopicId?: number,
): Promise<ParsedPost & { inaccessibleTopicId?: number }> {
  // Older schedules and jobs only carry the post ID.
  const topicId = scheduledTopicId ?? (await findSaved(postId))?.topic_id;
  const page = await scrape(postId, topicId);
  if (page.post) return page;

  // A wildcard miss says nothing about the rest of the topic.
  if (topicId && !page.success && page.failedReason === 'Topic not found') {
    return { ...page, inaccessibleTopicId: topicId };
  }

  if (
    topicId === undefined ||
    !page.success ||
    !page.pagePosts.length ||
    !page.pagePosts.every((p) => p.topic_id === topicId && p.post_id > 0)
  ) {
    throw new Error(`Inconclusive rescrape for post ${postId}`);
  }
  return page;
}
