import { and, asc, gt, gte, or } from 'drizzle-orm';
import { load } from 'cheerio';
import { sub } from 'date-fns';
import pluralize from 'pluralize';

import { getRedisClient } from '##/platform/cache/cache';
import { sponsorTextsForSimpleX } from '##/platform/config/constants';
import { db } from '##/platform/db/client';
import { merits as meritsTable, posts as postsTable } from '##/platform/db/schema';
import { createMentionRegex, isUserMentionedInPost } from '##/platform/forum/utils';
import logger from '##/platform/logger';

import type { SimpleX } from './main';

import { LastCheckedType, NotificationType } from './db';

const userNextSponsorMap = new Map();

function getSponsorPhrase(contactId: number) {
  const sponsorIndex = userNextSponsorMap.get(contactId) || 0;
  userNextSponsorMap.set(contactId, sponsorIndex + 1);

  return sponsorTextsForSimpleX[sponsorIndex % sponsorTextsForSimpleX.length];
}

class Checker {
  simpleX: SimpleX;
  lastPostId: number;
  lastMeritDate: Date;

  constructor(simpleX: SimpleX) {
    this.simpleX = simpleX;

    this.lastPostId = 0;
    this.lastMeritDate = sub(new Date(), { hours: 24 });

    logger.info(
      { lastPostId: this.lastPostId, lastMeritDate: this.lastMeritDate },
      'Checker initialized',
    );
  }

  private filterPostContent(content: string): string {
    const $ = load(content);
    const data = $('body');
    data.children('div.quote, div.quoteheader').remove();
    data.find('br').replaceWith('&nbsp;');
    return data
      .text()
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  async run() {
    // Include transactions committed just after the previous scan began. SQLite
    // notification keys suppress repeats within the overlapping interval.
    const started = new Date();
    const previous = await this.simpleX.db.getLastChecked({ type: LastCheckedType.INGESTION });
    const since = sub(previous ? new Date(previous.key) : started, { minutes: 1 });
    const lastCheckedPost = await this.simpleX.db.getLastChecked({ type: LastCheckedType.POST_ID });

    if (lastCheckedPost) {
      this.lastPostId = Number(lastCheckedPost.key);
    }

    const lastCheckedMerit = await this.simpleX.db.getLastChecked({
      type: LastCheckedType.MERIT_DATE,
    });

    if (lastCheckedMerit) {
      this.lastMeritDate = new Date(lastCheckedMerit.key);
    }

    const redis = getRedisClient();

    const posts = await db
      .select()
      .from(postsTable)
      .where(
        and(
          or(gt(postsTable.post_id, this.lastPostId), gte(postsTable.created_at, since)),
          gte(postsTable.date, sub(new Date(), { minutes: 30 })),
        ),
      )
      .orderBy(asc(postsTable.post_id));

    const twentyFourHoursAgo = sub(new Date(), { hours: 24 });
    if (this.lastMeritDate < twentyFourHoursAgo) {
      this.lastMeritDate = twentyFourHoursAgo;
      await this.simpleX.db.updateLastChecked({
        type: LastCheckedType.MERIT_DATE,
        key: this.lastMeritDate.toISOString(),
      });
    }

    const merits = await db.query.merits.findMany({
      where: and(
        gte(meritsTable.date, twentyFourHoursAgo),
        or(gt(meritsTable.date, this.lastMeritDate), gte(meritsTable.created_at, since)),
      ),
      with: { post: true },
      orderBy: [asc(meritsTable.date)],
    });

    const trackedPhrases = await this.simpleX.db.getTrackedPhrases();
    const trackedTopics = await this.simpleX.db.getTrackedTopics();
    const trackedUsers = await this.simpleX.db.getTrackedUsers();
    const ignoredUsers = await this.simpleX.db.getIgnoredUsers();
    const ignoredTopics = await this.simpleX.db.getIgnoredTopics();

    let users = (await this.simpleX.db.getUsers({ enable_mentions: true })).filter(
      (user) => !user.deleted_at,
    );

    const notifiedSet = new Set<string>();

    for (const post of posts) {
      logger.debug(`Checking post ${post.post_id}`);
      const ignoringPostAuthor = ignoredUsers.filter(
        (ignoredUser) => ignoredUser.username.toLowerCase() === post.author.toLowerCase(),
      );
      const ignoringPostTopic = ignoredTopics.filter(
        (ignoredTopic) => ignoredTopic.topic_id === post.topic_id,
      );

      for (const user of users) {
        const key = `postNotification:${user.contact_id}:${post.post_id}`;
        if (
          !isUserMentionedInPost(
            post.content,
            { username: user.forum_username ?? undefined },
            user.only_direct,
          ).isMentioned
        )
          continue;
        if (user.forum_username?.toLowerCase() === post.author.toLowerCase()) continue;
        if (ignoringPostAuthor.find((ignoring) => ignoring.contact_id === user.contact_id))
          continue;
        if (ignoringPostTopic.find((ignoring) => ignoring.contact_id === user.contact_id)) continue;
        if (await redis.get(key)) continue;
        const notificationExists = await this.simpleX.db.getNotifications({
          contact_id: user.contact_id,
          key,
        });
        if (notificationExists.length > 0) continue;
        if (notifiedSet.has(`${user.contact_id}:${post.post_id}`)) continue;

        logger.info({ contactId: user.contact_id, post }, 'Sending mention notification');

        const postUrl = `https://bitcointalk.org/index.php?topic=${post.topic_id}.msg${post.post_id}#msg${post.post_id}`;
        const messageText = `💬 Mentioned by *${post.author}* in *${
          post.title
        }* \n\n${postUrl}\n\n_${this.filterPostContent(post.content).substring(0, 150).trim()}..._${getSponsorPhrase(
          user.contact_id,
        )}`;
        const msg = await this.simpleX.sendMessage(user.contact_id, messageText);
        if (msg.sent) {
          await this.simpleX.db.createNotification({
            contact_id: user.contact_id,
            type: NotificationType.MENTION,
            key,
            message: messageText,
            sent: true,
          });
        } else if (!msg.deleted) {
          await this.simpleX.db.createNotification({
            contact_id: user.contact_id,
            type: NotificationType.MENTION,
            key,
            message: messageText,
            sent: false,
          });
        }
        await redis.set(key, '1', 'EX', 1800);
        notifiedSet.add(`${user.contact_id}:${post.post_id}`);
      }

      for (const trackedUser of trackedUsers) {
        if (post.author.toLowerCase() !== trackedUser.username.toLowerCase()) continue;
        const user = await this.simpleX.db.getUser(trackedUser.contact_id);
        if (!user || user.deleted_at) continue;
        if (user.forum_username?.toLowerCase() === post.author.toLowerCase()) continue;
        if (ignoringPostTopic.find((ignoring) => ignoring.contact_id === user.contact_id)) continue;
        if (notifiedSet.has(`${user.contact_id}:${post.post_id}`)) continue;

        const key = `postNotification:${user.contact_id}:${post.post_id}`;
        if (await redis.get(key)) continue;
        const notificationExists = await this.simpleX.db.getNotifications({
          contact_id: user.contact_id,
          key,
        });
        if (notificationExists.length > 0) continue;

        logger.info({ contactId: user.contact_id, post }, 'Sending tracked user notification');

        const postUrl = `https://bitcointalk.org/index.php?topic=${post.topic_id}.msg${post.post_id}#msg${post.post_id}`;
        const messageText = `👤 New reply by tracked user *${post.author}* on *${
          post.title
        }* \n\n${postUrl}\n\n_${this.filterPostContent(post.content).substring(0, 150).trim()}..._${getSponsorPhrase(
          user.contact_id,
        )}`;
        const msg = await this.simpleX.sendMessage(user.contact_id, messageText);
        if (msg.sent) {
          await this.simpleX.db.createNotification({
            contact_id: user.contact_id,
            type: NotificationType.TRACKED_USER,
            key,
            message: messageText,
            sent: true,
          });
        } else if (!msg.deleted) {
          await this.simpleX.db.createNotification({
            contact_id: user.contact_id,
            type: NotificationType.TRACKED_USER,
            key,
            message: messageText,
            sent: false,
          });
        }
        await redis.set(key, '1', 'EX', 1800);
        notifiedSet.add(`${user.contact_id}:${post.post_id}`);
      }

      for (const trackedTopic of trackedTopics) {
        if (post.topic_id !== trackedTopic.topic_id) continue;
        const user = await this.simpleX.db.getUser(trackedTopic.contact_id);
        if (!user || user.deleted_at) continue;
        if (user.forum_username?.toLowerCase() === post.author.toLowerCase()) continue;
        if (ignoringPostAuthor.find((ignoring) => ignoring.contact_id === user.contact_id))
          continue;
        if (notifiedSet.has(`${user.contact_id}:${post.post_id}`)) continue;
        const key = `postNotification:${user.contact_id}:${post.post_id}`;
        if (await redis.get(key)) continue;
        const notificationExists = await this.simpleX.db.getNotifications({
          contact_id: user.contact_id,
          key,
        });
        if (notificationExists.length > 0) continue;

        logger.info({ contactId: user.contact_id, post }, 'Sending tracked topic notification');

        const postUrl = `https://bitcointalk.org/index.php?topic=${post.topic_id}.msg${post.post_id}#msg${post.post_id}`;
        const messageText = `📄 New reply by *${post.author}* on tracked topic *${
          post.title
        }* \n\n${postUrl}\n\n_${this.filterPostContent(post.content).substring(0, 150).trim()}..._${getSponsorPhrase(
          user.contact_id,
        )}`;
        const msg = await this.simpleX.sendMessage(user.contact_id, messageText);
        if (msg.sent) {
          await this.simpleX.db.createNotification({
            contact_id: user.contact_id,
            type: NotificationType.TRACKED_TOPIC,
            key,
            message: messageText,
            sent: true,
          });
        } else if (!msg.deleted) {
          await this.simpleX.db.createNotification({
            contact_id: user.contact_id,
            type: NotificationType.TRACKED_TOPIC,
            key,
            message: messageText,
            sent: false,
          });
        }
        await redis.set(key, '1', 'EX', 1800);
        notifiedSet.add(`${user.contact_id}:${post.post_id}`);
      }

      for (const trackedPhrase of trackedPhrases) {
        const phraseRegex = createMentionRegex(trackedPhrase.phrase);
        if (post.content.match(phraseRegex) === null) continue;
        const user = await this.simpleX.db.getUser(trackedPhrase.contact_id);
        if (!user || user.deleted_at) continue;
        if (user.forum_username?.toLowerCase() === post.author.toLowerCase()) continue;
        if (ignoringPostAuthor.find((ignoring) => ignoring.contact_id === user.contact_id))
          continue;
        if (ignoringPostTopic.find((ignoring) => ignoring.contact_id === user.contact_id)) continue;
        if (notifiedSet.has(`${user.contact_id}:${post.post_id}`)) continue;
        const key = `postNotification:${user.contact_id}:${post.post_id}`;
        if (await redis.get(key)) continue;
        const notificationExists = await this.simpleX.db.getNotifications({
          contact_id: user.contact_id,
          key,
        });
        if (notificationExists.length > 0) continue;

        logger.info({ contactId: user.contact_id, post }, 'Sending tracked phrase notification');

        const postUrl = `https://bitcointalk.org/index.php?topic=${post.topic_id}.msg${post.post_id}#msg${post.post_id}`;
        const messageText = `🔠 Found tracked phrase *${trackedPhrase.phrase}* by *${post.author}* in *${
          post.title
        }* \n\n${postUrl}\n\n_${this.filterPostContent(post.content).substring(0, 150).trim()}..._${getSponsorPhrase(
          user.contact_id,
        )}`;
        const msg = await this.simpleX.sendMessage(user.contact_id, messageText);
        if (msg.sent) {
          await this.simpleX.db.createNotification({
            contact_id: user.contact_id,
            type: NotificationType.TRACKED_PHRASE,
            key,
            message: messageText,
            sent: true,
          });
        } else if (!msg.deleted) {
          await this.simpleX.db.createNotification({
            contact_id: user.contact_id,
            type: NotificationType.TRACKED_PHRASE,
            key,
            message: messageText,
            sent: false,
          });
        }
        await redis.set(key, '1', 'EX', 1800);
        notifiedSet.add(`${user.contact_id}:${post.post_id}`);
      }
    }

    if (posts.length > 0) {
      this.lastPostId = Math.max(this.lastPostId, posts[posts.length - 1].post_id);
      await this.simpleX.db.updateLastChecked({
        type: LastCheckedType.POST_ID,
        key: this.lastPostId.toString(),
      });
    }

    users = (await this.simpleX.db.getUsers({ enable_merits: true })).filter(
      (user) => !user.deleted_at,
    );

    for (const merit of merits) {
      logger.debug(`Checking merit ${merit.id}`);
      for (const user of users) {
        const key = `meritNotification:${user.contact_id}:${merit.id}`;
        if (merit.receiver_uid !== user.forum_user_uid) continue;
        if (await redis.get(key)) continue;
        const notificationExists = await this.simpleX.db.getNotifications({
          contact_id: user.contact_id,
          key,
        });
        if (notificationExists.length > 0) continue;
        logger.info({ contactId: user.contact_id, merit }, 'Sending merit notification');

        const postUrl = `https://bitcointalk.org/index.php?topic=${merit.topic_id}.msg${merit.post_id}#msg${merit.post_id}`;
        const messageText = `⭐️ Received *${merit.amount}* ${pluralize('merit', merit.amount)} by *${
          merit.sender
        }* for *${merit.post.title}* \n\n${postUrl}${getSponsorPhrase(user.contact_id)}`;
        const msg = await this.simpleX.sendMessage(user.contact_id, messageText);
        if (msg.sent) {
          await this.simpleX.db.createNotification({
            contact_id: user.contact_id,
            type: NotificationType.MERIT,
            key,
            message: messageText,
            sent: true,
          });
        } else if (!msg.deleted) {
          await this.simpleX.db.createNotification({
            contact_id: user.contact_id,
            type: NotificationType.MERIT,
            key,
            message: messageText,
            sent: false,
          });
        }
        await redis.set(key, '1', 'EX', 86400);
      }
    }

    if (merits.length > 0 && merits[merits.length - 1].date > this.lastMeritDate) {
      this.lastMeritDate = merits[merits.length - 1].date;
      await this.simpleX.db.updateLastChecked({
        type: LastCheckedType.MERIT_DATE,
        key: this.lastMeritDate.toISOString(),
      });
    }
    await this.simpleX.db.updateLastChecked({
      type: LastCheckedType.INGESTION,
      key: started.toISOString(),
    });
  }

  async start() {
    try {
      await this.run();
    } catch (error) {
      logger.error({ error }, 'SimpleX check failed');
    }
    setTimeout(() => void this.start(), 1000 * 5);
  }
}

export default Checker;
