import { afterCursor } from './cursor';
import type { Client } from '@elastic/elasticsearch';
import type { Database } from '##/platform/db/client';

import { load } from 'cheerio';
import { asc, sql } from 'drizzle-orm';

import { cache } from '##/platform/cache/cache';
import { postsVersions } from '##/platform/db/schema';
import { isValidPostgresInt } from '##/platform/forum/utils';
import baseLogger from '##/platform/logger';

interface QuoteContent {
  author: string;
  content: string;
  topic_id: number | null;
  post_id: number | null;
}

interface PostDocVersion {
  id: string;
  post_id: number;
  new_title: string | null;
  new_content: string | null;
  new_content_without_quotes: string | null;
  quotes: QuoteContent[];
  urls: string[];
  image_urls: string[];
  edit_date: Date | null;
  deleted: boolean;
  created_at: Date;
}

interface PostContent {
  content: string | null;
  content_without_quotes: string | null;
  quotes: QuoteContent[];
  urls: string[];
  image_urls: string[];
}

interface VersionSyncRow {
  id: string;
  post_id: number;
  new_title: string | null;
  new_content: string | null;
  edit_date: Date | null;
  deleted: boolean;
  created_at: Date;
  updated_at: string;
}

interface LastSyncState {
  lastId?: string;
  lastUpdatedAt: string;
}

export class SyncPostsVersionsPipeline {
  private readonly logger = baseLogger.child({ pipeline: 'syncPostsVersionsPipeline' });
  private readonly POSTS_INDEX_NAME = 'posts_v3';
  private readonly SYNC_BATCH_SIZE = 30000;
  private readonly INDEX_BATCH_SIZE = 10;

  constructor(
    private readonly db: Database,
    private readonly esClient: Client,
  ) {}

  public async execute(bootstrap?: boolean): Promise<LastSyncState | undefined> {
    try {
      return await this.syncVersions(bootstrap);
    } catch (error) {
      this.logger.error({ error }, 'Error during synchronization');
      if (bootstrap) throw error;
      return undefined;
    }
  }

  private extractPostContent(html: string | null): PostContent {
    if (!html) {
      return { content: null, content_without_quotes: null, quotes: [], urls: [], image_urls: [] };
    }

    const $ = load(html);
    const quotes: QuoteContent[] = [];
    let contentWithoutQuotes = $('body').html() ?? '';

    $('div.quoteheader').each((_, quoteHeaderElement) => {
      const quoteHeader = $(quoteHeaderElement);
      const quoteDiv = quoteHeader.next('div.quote');

      const isRegularQuote = quoteHeader.children('a:not(.ul)').length === 0;
      if (isRegularQuote) return;

      const authorMatch = quoteHeader.text().match(/Quote from: (.*?) on/);
      if (!authorMatch) return;

      const author = authorMatch[1];

      const quoteText =
        quoteDiv
          .clone()
          .children('br')
          .each((_i, el) => {
            $(el).replaceWith(' ');
          })
          .end()
          .children('.quoteheader')
          .each((_i, el) => {
            if ($(el).children('a:not(.ul)').length > 0) {
              $(el.next).remove();
            }
            $(el).remove();
          })
          .end()
          .html()
          ?.trim() ?? '';

      const fullQuoteHtml =
        (quoteHeader.prop('outerHTML') ?? '') + (quoteDiv.prop('outerHTML') ?? '');

      const postUrl = quoteHeader.find('a').attr('href');
      if (!postUrl) return;

      const url = new URL(postUrl);
      const topicParam = url.searchParams.get('topic');
      const hashPart = url.hash;
      if (!topicParam || !hashPart) return;

      let topicId: number | null = Number(topicParam.split('.')[0]);
      let postId: number | null = Number(hashPart.split('msg')[1]);

      if (!isValidPostgresInt(postId)) postId = null;
      if (!isValidPostgresInt(topicId)) topicId = null;

      quotes.push({
        content: quoteText.trim(),
        author,
        topic_id: topicId,
        post_id: postId,
      });

      contentWithoutQuotes = contentWithoutQuotes.replace(fullQuoteHtml, '');
    });

    const content = $('body').html();
    const urls = new Set<string>();
    const imageUrls = new Set<string>();

    $('img.userimg').each((_, imgElement) => {
      const img = $(imgElement);
      let src = img.attr('src');
      if (!src) return;
      if (src.startsWith('https://bitcointalk.org/Smileys/')) return;

      if (src.startsWith('https://ip.bitcointalk.org/')) {
        const urlObj = new URL(src);
        const imageUrl = urlObj.searchParams.get('u');
        if (imageUrl) src = imageUrl;

        try {
          src = imageUrl ? decodeURIComponent(imageUrl) : src;
        } catch {
          this.logger.warn({ src }, '[SyncPosts] Invalid decodeURIComponent image url');
        }
      }

      if (src.length >= 256) return;
      imageUrls.add(src);
    });

    $('a.ul').each((_, aElement) => {
      const href = $(aElement).attr('href');
      if (!href || href.length >= 256) return;
      urls.add(href);
    });

    return {
      content,
      content_without_quotes: contentWithoutQuotes,
      quotes,
      urls: Array.from(urls),
      image_urls: Array.from(imageUrls),
    };
  }

  private async batchProcess(versions: VersionSyncRow[]): Promise<void> {
    const versionsToUpdateMap = new Map<number, PostDocVersion[]>();

    for (const version of versions) {
      const { content_without_quotes, content, quotes, urls, image_urls } = this.extractPostContent(
        version.new_content,
      );
      const newVersion: PostDocVersion = {
        id: version.id,
        post_id: version.post_id,
        new_title: version.new_title,
        new_content: content,
        new_content_without_quotes: content_without_quotes,
        quotes,
        edit_date: version.edit_date,
        deleted: version.deleted,
        urls,
        image_urls,
        created_at: version.created_at,
      };
      versionsToUpdateMap.set(version.post_id, [
        ...(versionsToUpdateMap.get(version.post_id) ?? []),
        newVersion,
      ]);
    }

    const updateChunks: unknown[][] = [];

    for (const [postId, newVersions] of versionsToUpdateMap.entries()) {
      const updateOperationInfo = {
        update: { _index: this.POSTS_INDEX_NAME, _id: postId.toString() },
      };

      const updateOperationContent = {
        script: {
          source: `
            if (ctx._source.versions == null) { 
              ctx._source.versions = params.newVersions; 
            } else { 
              def existingVersionIds = new HashSet(ctx._source.versions.stream().map(m -> m.id).collect(Collectors.toList()));
              for (newVersion in params.newVersions) { 
                if (!existingVersionIds.contains(newVersion.id)) { 
                  ctx._source.versions.add(newVersion); 
                } 
              } 
            }

            if (ctx._source.versions.size() > 0) {
              ctx._source.versions.sort((a, b) -> a.created_at.compareTo(b.created_at));
              
              int versionCounter = 1;
              for (version in ctx._source.versions) {
                version.version_number = versionCounter;
                versionCounter += 1;
              }
              
              ctx._source.versions_count = ctx._source.versions.size();
            }
          `,
          lang: 'painless',
          params: { newVersions },
        },
      };

      if (updateChunks.length === 0 || updateChunks.at(-1)!.length === this.INDEX_BATCH_SIZE * 2) {
        updateChunks.push([updateOperationInfo, updateOperationContent]);
      } else {
        updateChunks.at(-1)!.push(updateOperationInfo, updateOperationContent);
      }
    }

    const results = await Promise.all(
      updateChunks.map((chunk) => this.esClient.bulk({ operations: chunk, refresh: false })),
    );

    if (results.some((result) => result.errors)) {
      const erroredItems = results
        .flatMap((result) => result.items)
        .filter(
          (item) =>
            item.index?.error || item.create?.error || item.update?.error || item.delete?.error,
        )
        .map((item) => ({
          id: item.index?._id,
          error:
            item.index?.error || item.create?.error || item.update?.error || item.delete?.error,
          status: item.index?.status,
        }));

      this.logger.error({ errored: erroredItems }, 'Index errored');
      throw new Error('Index errored');
    }
  }

  private async syncVersions(bootstrap?: boolean): Promise<LastSyncState> {
    let lastId: string | undefined;
    let lastUpdatedAt: string;

    if (bootstrap) {
      lastUpdatedAt = new Date(0).toISOString();
    } else {
      ({ lastUpdatedAt, lastId } = (await cache.recover<LastSyncState>(
        'syncState:posts-versions',
      )) ?? {
        lastUpdatedAt: new Date(0).toISOString(),
      });
    }

    let stop = false;
    let lastState = { lastUpdatedAt, lastId };

    while (!stop) {
      const rows = await this.db
        .select({
          id: postsVersions.id,
          post_id: postsVersions.post_id,
          new_title: postsVersions.new_title,
          new_content: postsVersions.new_content,
          edit_date: postsVersions.edit_date,
          deleted: postsVersions.deleted,
          created_at: postsVersions.created_at,
          updated_at: sql<string>`${postsVersions.updated_at}::text`,
        })
        .from(postsVersions)
        .where(afterCursor(postsVersions.updated_at, postsVersions.id, lastUpdatedAt, lastId))
        .orderBy(asc(postsVersions.updated_at), asc(postsVersions.id))
        .limit(this.SYNC_BATCH_SIZE);

      if (rows.length) {
        await this.batchProcess(rows);
        lastId = rows.at(-1)!.id;
        lastUpdatedAt = rows.at(-1)!.updated_at;

        if (!bootstrap) {
          await cache.save('syncState:posts-versions', { lastUpdatedAt, lastId });
        }

        this.logger.debug(
          `Processed ${rows.length} versions records. Last updated_at: ${lastUpdatedAt}`,
        );
      }

      if (rows.length < this.SYNC_BATCH_SIZE) {
        lastState = { lastUpdatedAt, lastId };
        this.logger.debug('Synchronization is up to date');
        stop = true;
      }
    }

    return lastState;
  }
}
