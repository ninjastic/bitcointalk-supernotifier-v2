import type { NextFunction, Request, Response } from 'express';
import type { PostFromES } from '##/platform/elastic/posts-search';

import { cache } from '##/platform/cache/cache';
import { getElasticClient } from '##/platform/elastic/client';

async function getAuthorUidFromUsername(username: string): Promise<{ author_uid: number } | null> {
  const cachedData = await cache.recover<{ author_uid: number }>(`authorUID:${username}`);
  if (cachedData) {
    return cachedData;
  }

  const author = await getElasticClient().search<PostFromES>({
    index: 'posts',
    _source: ['author', 'author_uid'],
    size: 1,
    query: {
      term: {
        author: {
          value: username,
          case_insensitive: true,
        },
      },
    },
  });

  if (!author.hits.hits.length) {
    return null;
  }

  const data = {
    author_uid: author.hits.hits[0]?._source.author_uid,
  };

  await cache.save(`authorUID:${username}`, data);
  return data;
}

async function getAuthorUid(
  request: Request,
  response: Response,
  next: NextFunction,
): Promise<Response | void> {
  if (request.params.username) {
    const data = await getAuthorUidFromUsername(request.params.username);

    if (!data) {
      return response.json({
        result: 'success',
        message: 'User not found',
        data: null,
      });
    }

    request.author_uid = data.author_uid;
  } else if (request.params.author_uid) {
    request.author_uid = request.params.author_uid ? Number(request.params.author_uid) : null;
  }

  return next();
}

export default getAuthorUid;
