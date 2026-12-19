import 'dotenv/config';
import type { NewPost, NewTopic } from '##/platform/db/types';

import inquirer from 'inquirer';

import { scrapePost } from '##/domain/posts/scraper/post-scraper';
import { connectDatabase, db, pool } from '##/platform/db/client';
import { posts, postsMissing, topics } from '##/platform/db/schema';

import { scrapeLoyceArchivePost } from './loyce/utils';

interface PromptAnswers {
  startPostId: number;
  endPostId: number;
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

const BATCH_SIZE = 50;

async function scrape() {
  const answers = await inquirer.prompt<PromptAnswers>([
    {
      name: 'startPostId',
      type: 'number',
      message: 'Post ID start?',
    },
    {
      name: 'endPostId',
      type: 'number',
      message: 'Post ID end?',
      validate: (value, { startPostId }) =>
        value >= startPostId || 'Can not be lower than the start value',
    },
  ]);

  await connectDatabase();

  const query = `
    WITH
    all_ids AS (
      SELECT
        generate_series($1::int, $2::int) AS id
    ),
    missing_ids AS (
      SELECT
        all_ids.id
      FROM
        all_ids
        LEFT JOIN posts ON all_ids.id = posts.post_id
        LEFT JOIN posts_missing ON all_ids.id = posts_missing.id
      WHERE
        posts.post_id IS NULL
        AND posts_missing.id IS NULL
    )
  SELECT
    id
  FROM
    missing_ids
  ORDER BY
    id ASC
  `;

  const missingIds: number[] = await pool
    .query<{ id: number }>(query, [answers.startPostId, answers.endPostId])
    .then((results) => results.rows.map((row) => row.id));

  console.log(`Range: [${answers.startPostId}, ${answers.endPostId}]`);
  console.log(`Found missing ids: ${missingIds.length}`);

  for (let i = 0; i < missingIds.length; i += BATCH_SIZE) {
    const batch = missingIds.slice(i, i + BATCH_SIZE);
    console.log(
      `Processing batch ${i / BATCH_SIZE + 1} of ${Math.ceil(missingIds.length / BATCH_SIZE)}`,
    );

    const postsToInsert: NewPost[] = [];
    const topicsToInsert: NewTopic[] = [];
    const idsNotFound: Array<{ id: number; verified_at: Date }> = [];

    for await (const id of batch) {
      console.log(`Checking post of id ${id}`);

      const { post: forumPost, topic } = await scrapePost(id);
      const loycePost = await scrapeLoyceArchivePost(id);

      if (forumPost) {
        const postFields = { ...forumPost };
        delete postFields.edited;
        const post: NewPost = { ...postFields, content: loycePost?.content ?? postFields.content };
        if (topic) {
          topicsToInsert.push(topic);
        }
        postsToInsert.push(post);
        continue;
      }

      if (loycePost) {
        const post: NewPost = { ...loycePost, archive: true };
        postsToInsert.push(post);
        continue;
      }

      console.log(`Post of id ${id} not found`);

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
      await db.insert(postsMissing).values(idsNotFound).onConflictDoNothing();
    }

    await sleep(1000);
  }
}

scrape().then(() => {
  process.exit(0);
});
