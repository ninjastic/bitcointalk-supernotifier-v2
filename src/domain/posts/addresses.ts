import type { Address, NewAddress, NewPostAddress, Post, PostAddress } from '##/platform/db/types';

import validate from 'bitcoin-address-validation';
import { load } from 'cheerio';
import { and, asc, desc, eq, sql } from 'drizzle-orm';

import { cache } from '##/platform/cache/cache';
import { db, pool } from '##/platform/db/client';
import { addresses, postsAddresses } from '##/platform/db/schema';
import { validateTronAddress } from '##/platform/forum/utils';

import { findPosts } from './posts';

export interface FindAddressesConditions {
  address?: string;
}

export interface FindAddressesByAuthorParams {
  username: string;
  limit: number;
  last_address?: string;
  last_created_at?: Date | string;
  last_id?: string;
}

export interface FindPostAddressesConditions {
  address?: string;
  coin?: string;
  post_id?: number;
  limit?: number;
  order?: 'asc' | 'desc' | 'ASC' | 'DESC';
}

export async function saveAddress(data: NewAddress): Promise<Address> {
  const [saved] = await db.insert(addresses).values(data).returning();
  return saved;
}

export async function findOneAddress(address: string): Promise<Address | undefined> {
  const rows = await db.select().from(addresses).where(eq(addresses.address, address)).limit(1);
  return rows[0];
}

export async function findAddressesByPostId(postId: number): Promise<Address[]> {
  return db
    .select()
    .from(addresses)
    .where(sql`${addresses.posts_id} @> ${`{${postId}}`}::int4[]`);
}

export async function findLatestAddressPostId(): Promise<number | undefined> {
  const result = await pool.query<{ post_id: number }>(
    'SELECT unnest(posts_id) AS post_id FROM addresses ORDER BY post_id DESC LIMIT 1',
  );
  return result.rows[0]?.post_id;
}

export async function findAddresses(
  conditions: FindAddressesConditions,
  limit: number,
): Promise<Address[]> {
  const query = db.select().from(addresses);
  if (conditions.address) {
    return query.where(eq(addresses.address, conditions.address)).limit(1);
  }
  return query.orderBy(sql`random()`).limit(limit);
}

export async function findAuthorsByAddress(
  address: string,
): Promise<Array<{ author: string; author_uid: number; posts_id: number[] }>> {
  const result = await pool.query<{ author: string; author_uid: number; posts_id: number[] }>(
    'SELECT p.author, p.author_uid, array_agg(p.post_id) AS posts_id FROM addresses a LEFT JOIN posts p ON p.post_id = ANY(posts_id) WHERE address = $1 GROUP BY author, author_uid',
    [address],
  );
  return result.rows;
}

export async function findAddressesByAuthor({
  username,
  limit,
  last_address,
  last_created_at,
  last_id,
}: FindAddressesByAuthorParams): Promise<Address[]> {
  if (last_address && last_created_at && last_id) {
    const result = await pool.query<Address>(
      'SELECT * FROM addresses WHERE ARRAY[$1::varchar] && array_lowercase(authors) AND (address, created_at, id) > ($3, $4, $5) ORDER BY address, created_at, id DESC LIMIT $2 OFFSET 1',
      [username, limit, last_address, last_created_at, last_id],
    );
    return result.rows;
  }

  const result = await pool.query<Address>(
    'SELECT * FROM addresses WHERE ARRAY[$1::varchar] && array_lowercase(authors) ORDER BY address, created_at, id DESC LIMIT $2',
    [username, limit],
  );
  return result.rows;
}

export async function findPostAddresses(
  conditions: FindPostAddressesConditions = {},
): Promise<PostAddress[]> {
  const { limit, order, address, coin, post_id } = conditions;
  const predicates = [];
  if (address !== undefined) predicates.push(eq(postsAddresses.address, address));
  if (coin !== undefined) predicates.push(eq(postsAddresses.coin, coin));
  if (post_id !== undefined) predicates.push(eq(postsAddresses.post_id, post_id));

  const orderDir =
    order?.toUpperCase() === 'ASC' ? asc(postsAddresses.post_id) : desc(postsAddresses.post_id);
  const query = db.select().from(postsAddresses);
  const filtered = predicates.length ? query.where(and(...predicates)) : query;
  return filtered.orderBy(orderDir).limit(limit || 100);
}

export async function findOnePostAddress(
  conditions: FindPostAddressesConditions = {},
): Promise<PostAddress | undefined> {
  const rows = await findPostAddresses({ ...conditions, limit: 1 });
  return rows[0];
}

export async function savePostAddress(data: NewPostAddress): Promise<PostAddress> {
  const [saved] = await db.insert(postsAddresses).values(data).returning();
  return saved;
}

export function parsePostAddresses(post: Pick<Post, 'post_id' | 'content'>): NewPostAddress[] {
  const bitcoinRegex =
    /(bc(0([ac-hj-np-z02-9]{39}|[ac-hj-np-z02-9]{59})|1[ac-hj-np-z02-9]{8,87})|[13][a-km-zA-HJ-NP-Z1-9]{25,35})/g;
  const ethereumRegex = /0x[a-fA-F0-9]{40}/g;
  const tronRegex = /\bT[A-Za-z1-9]{33}\b/g;

  const $ = load(post.content);
  const data = $('body');
  data.children('div.quoteheader').remove();
  data.children('div.quote').remove();
  data.find('br').replaceWith('&nbsp;');
  const contentWithoutQuotes = data
    .text()
    .replace(/\s{2,}/g, ' ')
    .trim();

  const bitcoinAddresses = contentWithoutQuotes.match(bitcoinRegex);
  const ethereumAddresses = contentWithoutQuotes.match(ethereumRegex);
  const tronAddresses = contentWithoutQuotes.match(tronRegex);

  const parsed: NewPostAddress[] = [];

  const pushUnique = (coin: string, address: string) => {
    if (!parsed.some((m) => m.post_id === post.post_id && m.address === address)) {
      parsed.push({ post_id: post.post_id, coin, address });
    }
  };

  if (bitcoinAddresses) {
    bitcoinAddresses.forEach((address) => {
      try {
        if (!validate(address)) return;
      } catch {
        return;
      }
      pushUnique('BTC', address);
    });
  }

  if (ethereumAddresses) {
    ethereumAddresses.forEach((address) => pushUnique('ETH', address));
  }

  if (tronAddresses) {
    tronAddresses.forEach((address) => {
      if (!validateTronAddress(address)) return;
      pushUnique('TRX', address);
    });
  }

  return parsed;
}

export async function checkPostsAddresses(): Promise<void> {
  let lastId = await cache.recover<number>('checkPostsAddresses:lastId');

  if (!lastId) {
    const last = await findOnePostAddress({ order: 'desc' });
    lastId = last?.post_id;
  }

  const recentPosts = await findPosts({
    after: lastId || 0,
    limit: 150,
    order: 'ASC',
  });

  const operations = recentPosts.flatMap((post) => parsePostAddresses(post));

  if (operations.length) {
    await db
      .insert(postsAddresses)
      .values(operations)
      .onConflictDoNothing({ target: [postsAddresses.address, postsAddresses.post_id] });
  }

  const lastCheckedPostId = recentPosts.length
    ? recentPosts[recentPosts.length - 1].post_id
    : lastId;

  await cache.save('checkPostsAddresses:lastId', lastCheckedPostId);
}
