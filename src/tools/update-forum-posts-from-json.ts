import 'dotenv/config';

import fs from 'node:fs';

import { closeDatabase } from '##/platform/db/client';
import { findOnePostByPostId } from '##/domain/posts/posts';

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

// The dump has no observation time or proof of a live fetch. Audit only.
async function audit() {
  try {
    for (const row of data) {
      const original = await findOnePostByPostId(row.postId);
      if (!original || original.content !== row.content || original.title !== row.title) {
        console.warn('Original missing or different', row.postId);
        process.exitCode = 1;
      }
    }
  } finally {
    await closeDatabase();
  }
}
void audit();
