import 'dotenv/config';
import type { ScrapedTopicOpResult } from '##/domain/posts/scraper/post-scraper';
import type { NewPost, NewTopic } from '##/platform/db/types';

import inquirer from 'inquirer';

import { retentionLive } from '##/domain/posts/retention';
import { scrapeTopicOp } from '##/domain/posts/scraper/post-scraper';
import { connectDatabase, db, pool } from '##/platform/db/client';
import { posts, topics, topicsMissing } from '##/platform/db/schema';

import { scrapeLoyceArchivePost } from './loyce/utils';

interface PromptAnswers {
  startTopicId: number;
  endTopicId: number;
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

const BATCH_SIZE = 50;

async function retryScrapeTopicOp(
  topicId: number,
  maxAttempts = 3,
  delayMs = 2000,
): Promise<ScrapedTopicOpResult | null> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await scrapeTopicOp(
        topicId,
        retentionLive() ? async (id) => (await scrapeLoyceArchivePost(id))?.content : undefined,
      );
    } catch (err) {
      lastError = err;
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`scrapeTopicOp failed (attempt ${attempt}/${maxAttempts}): ${message}`);
      if (attempt < maxAttempts) {
        await new Promise((res) => setTimeout(res, delayMs));
      }
    }
  }
  console.error(`scrapeTopicOp failed after ${maxAttempts} attempts`, lastError);
  return null;
}

async function scrape() {
  const answers = await inquirer.prompt<PromptAnswers>([
    {
      name: 'startTopicId',
      type: 'number',
      message: 'Topic ID start?',
    },
    {
      name: 'endTopicId',
      type: 'number',
      message: 'Topic ID end?',
      validate: (value, { startTopicId }) =>
        value >= startTopicId || 'Can not be lower than the start value',
    },
  ]);

  await connectDatabase();

  const query = `
    with
        all_ids as (
    select
      generate_series($1::int, $2::int) as id
        ),
        missing_ids as (
    select
      all_ids.id
    from
      all_ids
    left join topics on all_ids.id = topics.topic_id
    left join topics_missing on all_ids.id = topics_missing.id
    where
      topics.topic_id is null
      and topics_missing.id is null
        )
      select
      id
    from
      missing_ids
    order by
      id asc
  `;

  const missingIds: number[] = await pool
    .query<{ id: number }>(query, [answers.startTopicId, answers.endTopicId])
    .then((results) => results.rows.map((row) => row.id));

  console.log(`Range: [${answers.startTopicId}, ${answers.endTopicId}]`);
  console.log(`Found missing topic ids: ${missingIds.length}`);

  for (let i = 0; i < missingIds.length; i += BATCH_SIZE) {
    const batch = missingIds.slice(i, i + BATCH_SIZE);
    console.log(
      `Processing batch ${i / BATCH_SIZE + 1} of ${Math.ceil(missingIds.length / BATCH_SIZE)}`,
    );

    const postsToInsert: NewPost[] = [];
    const topicsToInsert: NewTopic[] = [];
    const idsNotFound: Array<{ id: number; verified_at: Date }> = [];

    for await (const id of batch) {
      console.log(`Checking topic of id ${id}`);

      const result = await retryScrapeTopicOp(id, 5, 2000);

      if (!result) {
        continue;
      }

      const { post: forumPost, topic } = result;

      if (forumPost && topic) {
        if (retentionLive()) continue;
        const loycePost = await scrapeLoyceArchivePost(forumPost.post_id).catch((err) => {
          console.log(`Loyce archive for post ${forumPost.post_id} request failed: ${err.message}`);
          return null;
        });
        const post: NewPost = { ...forumPost, content: loycePost?.content ?? forumPost.content };
        postsToInsert.push(post);
        topicsToInsert.push(topic);
        console.log(`Topic of id ${id} found!`);
        continue;
      }

      console.log(`Topic of id ${id} not found`);
      idsNotFound.push({ id, verified_at: new Date() });
    }

    console.log('postsToInsert length', postsToInsert.length);
    if (postsToInsert.length) {
      await db.insert(posts).values(postsToInsert).onConflictDoNothing();
    }

    console.log('topicsToInsert length', topicsToInsert.length);
    if (topicsToInsert.length) {
      await db.insert(topics).values(topicsToInsert).onConflictDoNothing();
    }

    console.log('idsNotFound length', idsNotFound.length);
    if (idsNotFound.length) {
      await db.insert(topicsMissing).values(idsNotFound).onConflictDoNothing();
    }

    await sleep(1000);
  }

  console.log(`Finished range [${answers.startTopicId}, ${answers.endTopicId}]`);
}

scrape().then(() => {
  process.exit(0);
});
