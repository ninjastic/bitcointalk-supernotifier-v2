import 'dotenv/config';
import inquirer from 'inquirer';

import { findPosts } from '##/domain/posts/posts';
import { connectDatabase } from '##/platform/db/client';
import { getElasticClient } from '##/platform/elastic/client';

interface PromptResponse {
  from: string;
  to: string;
}

async function main() {
  await connectDatabase();

  const { from, to } = await inquirer
    .prompt<PromptResponse>([
      {
        type: 'input',
        name: 'from',
        message: 'From Id',
        validate: (value) => !Number.isNaN(Number(value)),
      },
      {
        type: 'input',
        name: 'to',
        message: 'To Id',
        validate: (value) => !Number.isNaN(Number(value)),
      },
    ])
    .catch(() => process.exit());

  const posts = await findPosts({
    after: Number(from),
    last: Number(to),
  });

  const operations = posts.flatMap((doc) => [{ index: { _index: 'posts' } }, doc]);

  const response = await getElasticClient().bulk({ body: operations });

  console.log(response);
}

main();
