import 'dotenv/config';
import chalk from 'chalk';
import { sql } from 'drizzle-orm';
import inquirer from 'inquirer';

import { scrapePost } from '##/domain/posts/scraper/post-scraper';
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
        validate: (data) => data.length === 2,
      },
    ])
    .then(async ({ data: [post_id] }) => {
      const { post } = await scrapePost(Number(post_id));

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
          message: 'Insert into database?',
          default: false,
        })
        .catch(() => process.exit())) as { choice: boolean };

      if (confirm.choice) {
        await db
          .insert(posts)
          .values([postFields])
          .onConflictDoUpdate({
            target: posts.post_id,
            set: {
              title: sql`excluded.title`,
              content: sql`excluded.content`,
              updated_at: new Date(),
            },
          })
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
