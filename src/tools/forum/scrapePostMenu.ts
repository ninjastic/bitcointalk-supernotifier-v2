import 'dotenv/config';
import chalk from 'chalk';
import inquirer from 'inquirer';

import { retentionLive } from '##/domain/posts/retention';
import { saveImportedPage, scrapePost } from '##/domain/posts/scraper/post-scraper';
import { connectDatabase, db } from '##/platform/db/client';
import { posts } from '##/platform/db/schema';

export async function scrapePostMenu(): Promise<void> {
  await connectDatabase();
  await inquirer
    .prompt([
      {
        type: 'input',
        name: 'data',
        message: 'URL of post',
        filter: (value) => {
          const [, postId] = value.match(/\.msg(\d+)/);
          return [postId];
        },
        validate: (data) => data.length === 1,
      },
    ])
    .then(async ({ data: [post_id] }) => {
      const page = await scrapePost(Number(post_id));
      const { post } = page;

      if (!post) {
        console.info('Post not found!');
        process.exit();
      }

      const postFields = { ...post };
      delete postFields.edited;

      Object.entries(postFields).forEach(([key, value]) => {
        console.info(chalk.green(`${key}: `), value);
      });

      const confirm = (await inquirer
        .prompt({
          type: 'confirm',
          name: 'choice',
          message: retentionLive()
            ? 'Save all posts on this page, including neighbours?'
            : 'Insert into database?',
          default: false,
        })
        .catch(() => process.exit())) as { choice: boolean };

      if (confirm.choice && retentionLive()) {
        const inserted = await saveImportedPage(page);
        console.info(`Saved page with ${inserted.length} new originals`);
      } else if (confirm.choice) {
        await db
          .insert(posts)
          .values([postFields])
          .onConflictDoNothing()
          .returning({ id: posts.id })
          .then((r) =>
            r.length
              ? console.info(`Inserted with id ${r[0].id}`)
              : console.log('Could not insert post'),
          );
      } else {
        console.info('Canceled!');
      }

      process.exit();
    });
}
