import type {
  AdvancedMatch,
  AdvancedMatchAuthor,
  AdvancedMatchBoard,
  AdvancedMatchTopic,
  AdvancedMatchWithRelations,
} from '##/platform/db/types';

export const CHECKER_ADVANCED_MATCHES_CACHE = 'advancedMatches:checker:v1';

export type CheckerAdvancedMatch = AdvancedMatch & {
  authors: AdvancedMatchAuthor[];
  boards: AdvancedMatchBoard[];
  topics: AdvancedMatchTopic[];
};

import { and, asc, eq } from 'drizzle-orm';

import { cache } from '##/platform/cache/cache';
import { db } from '##/platform/db/client';
import {
  advancedMatchAuthors,
  advancedMatchBoards,
  advancedMatches,
  advancedMatchTopics,
} from '##/platform/db/schema';

export interface CreateAdvancedMatchInput {
  telegram_id: string;
  name: string;
  title_regex?: string | null;
  content_regex?: string | null;
  only_topics?: boolean;
  authors?: string[];
  board_ids?: number[];
  topic_ids?: number[];
}

export interface UpdateAdvancedMatchInput {
  name?: string | null;
  title_regex?: string | null;
  content_regex?: string | null;
  only_topics?: boolean;
  authors?: string[];
  board_ids?: number[];
  topic_ids?: number[];
}

export interface FindAdvancedMatchConditions {
  id?: string;
  telegram_id?: string;
}

const FULL_RELATIONS = {
  user: true,
  authors: true,
  boards: {
    with: {
      board: true,
    },
  },
  topics: {
    with: {
      topic: {
        with: {
          post: true,
        },
      },
    },
  },
} as const;

function validateRegex(pattern: string | null | undefined): void {
  if (!pattern) return;
  RegExp(pattern, 'i');
}

function buildWhere(conditions: FindAdvancedMatchConditions) {
  const predicates = [];
  if (conditions.id !== undefined) predicates.push(eq(advancedMatches.id, conditions.id));
  if (conditions.telegram_id !== undefined) {
    predicates.push(eq(advancedMatches.telegram_id, conditions.telegram_id));
  }
  return predicates.length ? and(...predicates) : undefined;
}

export async function findAdvancedMatches(
  conditions: FindAdvancedMatchConditions,
): Promise<AdvancedMatchWithRelations[]> {
  const rows = await db.query.advancedMatches.findMany({
    where: buildWhere(conditions),
    with: {
      authors: true,
      boards: { with: { board: true } },
      topics: { with: { topic: { with: { post: true } } } },
    },
    orderBy: [asc(advancedMatches.created_at)],
  });
  return rows as AdvancedMatchWithRelations[];
}

export async function getCheckerAdvancedMatches(): Promise<CheckerAdvancedMatch[]> {
  const cached = await cache.recover<CheckerAdvancedMatch[]>(CHECKER_ADVANCED_MATCHES_CACHE);
  if (cached) return cached;

  const rows = await db.query.advancedMatches.findMany({
    with: {
      authors: true,
      boards: true,
      topics: true,
    },
    orderBy: [asc(advancedMatches.created_at)],
  });
  await cache.save(CHECKER_ADVANCED_MATCHES_CACHE, rows);
  return rows as CheckerAdvancedMatch[];
}

export async function findOneAdvancedMatch(
  conditions: FindAdvancedMatchConditions,
): Promise<AdvancedMatchWithRelations | undefined> {
  const row = await db.query.advancedMatches.findFirst({
    where: buildWhere(conditions),
    with: FULL_RELATIONS,
  });
  return row as AdvancedMatchWithRelations | undefined;
}

export async function findAdvancedMatchById(
  id: string,
): Promise<AdvancedMatchWithRelations | undefined> {
  const cacheKey = `advancedMatches:id:${id}`;
  const cached = await cache.recover<AdvancedMatchWithRelations>(cacheKey);
  if (cached) return cached;

  const row = await findOneAdvancedMatch({ id });
  if (row) {
    await cache.save(cacheKey, row, 'EX', 1800);
  }
  return row;
}

export async function findAdvancedMatchesByTelegramId(
  telegramId: string,
): Promise<AdvancedMatchWithRelations[]> {
  const cacheKey = `advancedMatches:${telegramId}`;
  const cached = await cache.recover<AdvancedMatchWithRelations[]>(cacheKey);
  if (cached) return cached;

  const rows = await findAdvancedMatches({ telegram_id: telegramId });
  await cache.save(cacheKey, rows, 'EX', 1800);
  return rows;
}

export async function createAdvancedMatch(
  data: CreateAdvancedMatchInput,
): Promise<AdvancedMatchWithRelations> {
  if (!data.name || !data.name.trim()) {
    throw new Error('Advanced match must have a name');
  }

  if (
    !data.title_regex &&
    !data.content_regex &&
    !data.authors?.length &&
    !data.board_ids?.length &&
    !data.topic_ids?.length
  ) {
    throw new Error('Advanced match must have at least one filter');
  }

  validateRegex(data.title_regex);
  validateRegex(data.content_regex);

  const createdId = await db.transaction(async (tx) => {
    const [inserted] = await tx
      .insert(advancedMatches)
      .values({
        telegram_id: data.telegram_id,
        name: data.name,
        title_regex: data.title_regex ?? null,
        content_regex: data.content_regex ?? null,
        only_topics: data.only_topics ?? false,
      })
      .returning({ id: advancedMatches.id });

    if (data.authors?.length) {
      await tx.insert(advancedMatchAuthors).values(
        data.authors.map((author) => ({
          advanced_match_id: inserted.id,
          author,
        })),
      );
    }

    if (data.board_ids?.length) {
      await tx.insert(advancedMatchBoards).values(
        data.board_ids.map((board_id) => ({
          advanced_match_id: inserted.id,
          board_id,
        })),
      );
    }

    if (data.topic_ids?.length) {
      await tx.insert(advancedMatchTopics).values(
        data.topic_ids.map((topic_id) => ({
          advanced_match_id: inserted.id,
          topic_id,
        })),
      );
    }

    return inserted.id;
  });

  await cache.invalidate(CHECKER_ADVANCED_MATCHES_CACHE);
  await cache.invalidate(`advancedMatches:${data.telegram_id}`);

  const fullMatch = await findOneAdvancedMatch({ id: createdId });
  return fullMatch!;
}

export async function updateAdvancedMatch(
  id: string,
  telegramId: string,
  data: UpdateAdvancedMatchInput,
): Promise<AdvancedMatchWithRelations> {
  const { authors, board_ids, topic_ids, ...parentPatch } = data;
  validateRegex(parentPatch.title_regex);
  validateRegex(parentPatch.content_regex);

  await db.transaction(async (tx) => {
    const [updatedRow] = await tx
      .update(advancedMatches)
      .set({
        ...parentPatch,
        updated_at: new Date(),
      })
      .where(and(eq(advancedMatches.id, id), eq(advancedMatches.telegram_id, telegramId)))
      .returning({ id: advancedMatches.id });

    if (!updatedRow) {
      throw new Error('Advanced match does not exist.');
    }

    if (authors !== undefined) {
      await tx.delete(advancedMatchAuthors).where(eq(advancedMatchAuthors.advanced_match_id, id));
      if (authors.length) {
        await tx.insert(advancedMatchAuthors).values(
          authors.map((author) => ({
            advanced_match_id: id,
            author,
          })),
        );
      }
    }

    if (board_ids !== undefined) {
      await tx.delete(advancedMatchBoards).where(eq(advancedMatchBoards.advanced_match_id, id));
      if (board_ids.length) {
        await tx.insert(advancedMatchBoards).values(
          board_ids.map((board_id) => ({
            advanced_match_id: id,
            board_id,
          })),
        );
      }
    }

    if (topic_ids !== undefined) {
      await tx.delete(advancedMatchTopics).where(eq(advancedMatchTopics.advanced_match_id, id));
      if (topic_ids.length) {
        await tx.insert(advancedMatchTopics).values(
          topic_ids.map((topic_id) => ({
            advanced_match_id: id,
            topic_id,
          })),
        );
      }
    }
  });

  await cache.invalidate(CHECKER_ADVANCED_MATCHES_CACHE);
  await cache.invalidate(`advancedMatches:id:${id}`);
  await cache.invalidate(`advancedMatches:${telegramId}`);

  const updated = await findOneAdvancedMatch({ id, telegram_id: telegramId });
  return updated!;
}

export async function removeAdvancedMatch(
  id: string,
  telegramId: string,
): Promise<AdvancedMatchWithRelations> {
  const existing = await findOneAdvancedMatch({ id, telegram_id: telegramId });

  if (!existing) {
    throw new Error('Advanced match does not exist.');
  }

  await db
    .delete(advancedMatches)
    .where(and(eq(advancedMatches.id, id), eq(advancedMatches.telegram_id, telegramId)));

  await cache.invalidate(CHECKER_ADVANCED_MATCHES_CACHE);
  await cache.invalidate(`advancedMatches:id:${id}`);
  await cache.invalidate(`advancedMatches:${telegramId}`);

  return existing;
}
