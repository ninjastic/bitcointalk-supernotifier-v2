import 'dotenv/config';
import type { NewPost } from '##/platform/db/types';

import chalk from 'chalk';
import inquirer from 'inquirer';

import { connectDatabase, db } from '##/platform/db/client';
import { posts } from '##/platform/db/schema';
import logger from '##/platform/logger';

export async function createPostMenu(): Promise<void> {
  return inquirer
    .prompt([
      {
        type: 'input',
        name: 'title',
        message: `Title of the post`,
        initial: 'This is a post',
        validate: (value) => value,
      },
      {
        type: 'input',
        name: 'content',
        message: 'Content of the post',
        initial: 'Hello @TryNinja!',
        validate: (value) => value,
      },
      {
        type: 'input',
        name: 'author',
        message: 'Author of the post',
        initial: 'satoshi',
        validate: (value) => value,
      },
      {
        type: 'input',
        name: 'author_uid',
        message: 'Author UID of the post',
        initial: '3',
        validate: (value) => value && !Number.isNaN(Number(value)),
      },
      {
        type: 'input',
        name: 'board_id',
        message: 'Board ID of the post',
        initial: '24',
        validate: (value) => value && !Number.isNaN(Number(value)),
      },
      {
        type: 'input',
        name: 'post_id',
        message: 'ID of the post (optional)',
        validate: (value) => !Number.isNaN(Number(value)),
      },
      {
        type: 'input',
        name: 'topic_id',
        message: 'Topic ID of the post',
        initial: '5248878',
        validate: (value) => value && !Number.isNaN(Number(value)),
      },
    ])
    .then(async (response) => {
      const randomId = Math.floor(Math.random() * Math.floor(10000));

      const createdPost: NewPost = {
        title: response.title,
        content: response.content,
        author: response.author,
        author_uid: Number(response.author_uid),
        board_id: Number(response.board_id),
        post_id: response.post_id ? Number(response.post_id) : Number(`99990${randomId}`),
        topic_id: Number(response.topic_id),
        date: new Date(),
        notified: false,
        notified_to: [],
        checked: false,
        boards: [],
        archive: false,
      };

      Object.entries(createdPost).forEach(([key, value]) => {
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
        await connectDatabase();

        await db
          .insert(posts)
          .values([createdPost])
          .onConflictDoNothing({ target: posts.post_id })
          .returning({ id: posts.id })
          .then((r) => {
            if (r.length) {
              console.info(`Inserted with id ${r[0].id}`);
            }
          });
      } else {
        console.info('Canceled!');
      }

      process.exit();
    })
    .catch((err) => logger.error(err));
}
