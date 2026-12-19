import 'dotenv/config';
import chalk from 'chalk';
import inquirer from 'inquirer';

import { getElasticClient } from '##/platform/elastic/client';
import logger from '##/platform/logger';

interface PromptResponse {
  newContent: string;
}

export async function censorAddressesMenu(): Promise<void> {
  const matches = [];

  await inquirer
    .prompt<PromptResponse>([
      {
        type: 'input',
        name: 'post_id',
        message: 'Address to remove',
        validate: async (value) => {
          const search = await getElasticClient().search({
            index: 'posts_addresses',
            query: {
              match: {
                address: value,
              },
            },
          });

          if (!search.hits.hits.length) {
            return false;
          }

          for (const match of search.hits.hits) {
            matches.push(match._source);
          }

          return search.hits.hits.length > 0;
        },
      },
    ])
    .catch((error) => {
      logger.error({ error });
      process.exit();
    });

  for (const match of matches) {
    Object.entries(match).forEach(([key, value]) => {
      console.info(chalk.green(`${key}: `), value);
    });

    console.log('\n');
  }

  console.log('Matches:', matches.length);

  const confirm = (await inquirer
    .prompt({
      type: 'confirm',
      name: 'choice',
      message: 'Remove from database?',
      default: false,
    })
    .catch(() => process.exit())) as { choice: boolean };

  if (confirm.choice) {
    for await (const match of matches) {
      await getElasticClient().delete({
        index: 'posts_addresses',
        id: `${match.address}_${match.post_id}`,
      });
    }
  } else {
    console.log('Canceled!');
  }

  process.exit();
}
