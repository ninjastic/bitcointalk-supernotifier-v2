import type { ModLog, NewModLog } from '##/platform/db/types';

import { sub } from 'date-fns';
import { and, desc, eq, gte, isNull, sql } from 'drizzle-orm';

import { db } from '##/platform/db/client';
import { modlog } from '##/platform/db/schema';

export type ModLogType =
  | 'remove_topic'
  | 'delete_reply'
  | 'nuke_user'
  | 'autoban_user'
  | 'sig_ban'
  | 'sig_ban_removed';

export interface FindModLogConditions {
  type: ModLogType;
  user_id: number;
  topic_id: number | null;
}

export async function saveModLog(data: NewModLog): Promise<ModLog> {
  const [saved] = await db.insert(modlog).values(data).returning();
  return saved;
}

export async function findModLog(data: FindModLogConditions): Promise<ModLog | undefined> {
  const rows = await db
    .select()
    .from(modlog)
    .where(
      and(
        eq(modlog.type, data.type),
        eq(modlog.user_id, data.user_id),
        data.topic_id === null ? isNull(modlog.topic_id) : eq(modlog.topic_id, data.topic_id),
      ),
    )
    .limit(1);
  return rows[0];
}

export async function findUncheckedModLogs(
  type?: ModLogType,
  minutes?: number | false,
): Promise<ModLog[]> {
  const predicates = [eq(modlog.checked, false)];

  if (minutes) {
    predicates.push(gte(modlog.created_at, sub(new Date(), { minutes })));
  }

  if (type) {
    predicates.push(eq(modlog.type, type));
  }

  return db
    .select()
    .from(modlog)
    .where(and(...predicates))
    .orderBy(desc(modlog.created_at));
}

export async function setModLogChecked(target: ModLog): Promise<void> {
  await db
    .update(modlog)
    .set({ checked: true, updated_at: sql`${modlog.updated_at}` })
    .where(eq(modlog.id, target.id));
}
