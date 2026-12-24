import 'dotenv/config';

import { dispatchNotifications } from '##/domain/notifications/outbox';
import { checkMerits } from '##/domain/merits/checker';
import { checkModLogs } from '##/domain/modlog/checker';
import { checkPostsAddresses } from '##/domain/posts/addresses';
import { checkPosts } from '##/domain/posts/checkers/checker';
import { connectDatabase } from '##/platform/db/client';
import { queueRepeatableFunction } from '##/platform/forum/utils';

async function checker() {
  await connectDatabase();

  queueRepeatableFunction(dispatchNotifications, 1000);
  queueRepeatableFunction(checkPosts, 1000 * 15);
  queueRepeatableFunction(checkMerits, 1000 * 60 * 5);
  queueRepeatableFunction(checkModLogs, 1000 * 60 * 5);
  queueRepeatableFunction(checkPostsAddresses, 1000 * 20);
}

void checker();
