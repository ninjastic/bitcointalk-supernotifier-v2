import 'dotenv/config';
import { eq } from 'drizzle-orm';
import fs from 'node:fs';

import { connectDatabase, db } from '##/platform/db/client';
import { posts } from '##/platform/db/schema';

const fileName = process.argv[2];

if (!fileName) {
  console.error('Missing json file.');
  process.exit(1);
}

interface PostData {
  postId: number;
  title: string;
  content: string;
}

const rawData = fs.readFileSync(fileName, 'utf8');
const data: PostData[] = JSON.parse(rawData);

async function run() {
  await connectDatabase();

  for (const post of data) {
    await db
      .update(posts)
      .set({
        title: post.title,
        content: post.content,
        updated_at: new Date(),
      })
      .where(eq(posts.post_id, post.postId));

    console.log(`Updated post ${post.postId}`);
  }
}

run();
