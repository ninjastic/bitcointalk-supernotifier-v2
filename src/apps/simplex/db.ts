import { Database } from 'bun:sqlite';
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import { type BunSQLiteDatabase, drizzle } from 'drizzle-orm/bun-sqlite';

import * as schema from './schema';

export interface SimpleXUser {
  contact_id: number;
  forum_username: string | null;
  forum_user_uid: number | null;
  enable_mentions: boolean;
  enable_merits: boolean;
  only_direct: boolean;
  deleted_at: string | null;
  created_at: string;
}

export interface TrackedPhrase {
  id: number;
  contact_id: number;
  phrase: string;
  created_at: string;
}

export interface TrackedTopic {
  id: number;
  contact_id: number;
  topic_id: number;
  created_at: string;
}

export interface TrackedUser {
  id: number;
  contact_id: number;
  username: string;
  created_at: string;
}

export interface IgnoredUser {
  id: number;
  contact_id: number;
  username: string;
  created_at: string;
}

export interface IgnoredTopic {
  id: number;
  contact_id: number;
  topic_id: number;
  created_at: string;
}

interface ConversationData {
  step: string;
  forum_username: string | null;
  forum_user_uid: number | null;
}

export interface RawConversation {
  id: number;
  contact_id: number;
  data: string | null;
  created_at: string;
}

export interface Conversation {
  id: number;
  contact_id: number;
  data: ConversationData;
  created_at: string;
}

export enum NotificationType {
  MENTION = 'MENTION',
  MERIT = 'MERIT',
  TRACKED_PHRASE = 'TRACKED_PHRASE',
  TRACKED_TOPIC = 'TRACKED_TOPIC',
  TRACKED_USER = 'TRACKED_USER',
}

export interface Notification {
  id: number;
  contact_id: number;
  type: NotificationType;
  key: string;
  message: string;
  sent: boolean;
  created_at: string;
}

export enum LastCheckedType {
  INGESTION = 'INGESTION',
  POST_ID = 'POST_ID',
  MERIT_DATE = 'MERIT_DATE',
}

export interface LastChecked {
  id: number;
  type: LastCheckedType;
  key: string;
  created_at: string;
}

class Db {
  sqlite: Database;

  db: BunSQLiteDatabase<typeof schema>;

  readonly ready: Promise<void>;

  constructor(filename = './simplex.db') {
    this.sqlite = new Database(filename);
    this.db = drizzle(this.sqlite, { schema });
    this.ready = this.initDB();
  }

  async initDB() {
    this.sqlite.exec(`
      CREATE TABLE IF NOT EXISTS users (
        contact_id INTEGER PRIMARY KEY AUTOINCREMENT,
        forum_username TEXT,
        forum_user_uid INTEGER,
        enable_mentions INTEGER DEFAULT 0,
        enable_merits INTEGER DEFAULT 0,
        only_direct INTEGER DEFAULT 0,
        deleted_at TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS conversations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        contact_id INTEGER NOT NULL,
        data TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS tracked_phrases (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        contact_id INTEGER NOT NULL,
        phrase TEXT NOT NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS tracked_topics (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        contact_id INTEGER NOT NULL,
        topic_id INTEGER NOT NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS notifications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        contact_id INTEGER NOT NULL,
        type TEXT NOT NULL,
        key TEXT NOT NULL,
        message TEXT NOT NULL DEFAULT '',
        sent INTEGER NOT NULL DEFAULT 0,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS tracked_users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        contact_id INTEGER NOT NULL,
        username TEXT NOT NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS ignored_users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        contact_id INTEGER NOT NULL,
        username TEXT NOT NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS ignored_topics (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        contact_id INTEGER NOT NULL,
        topic_id INTEGER NOT NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
    `);

    const lastCheckedTableExists = this.sqlite
      .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'last_checked'")
      .get();

    if (!lastCheckedTableExists) {
      this.sqlite.exec(`
        CREATE TABLE IF NOT EXISTS last_checked (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          type TEXT NOT NULL,
          key TEXT NOT NULL,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP
        );
      `);

      await this.db.insert(schema.lastChecked).values([
        {
          type: LastCheckedType.POST_ID,
          key: '0',
        },
        {
          type: LastCheckedType.MERIT_DATE,
          key: new Date().toISOString(),
        },
      ]);
    }

    this.sqlite.exec('PRAGMA journal_mode=WAL;');
  }

  close(): void {
    this.sqlite.close();
  }

  async getLastChecked(where: Partial<LastChecked>): Promise<LastChecked | undefined> {
    const conditions = [];
    if (where.id !== undefined) conditions.push(eq(schema.lastChecked.id, where.id));
    if (where.type !== undefined) conditions.push(eq(schema.lastChecked.type, where.type));
    if (where.key !== undefined) conditions.push(eq(schema.lastChecked.key, where.key));
    if (where.created_at !== undefined) {
      conditions.push(eq(schema.lastChecked.created_at, where.created_at));
    }

    const query = this.db.select().from(schema.lastChecked);
    const rows = conditions.length
      ? await query.where(and(...conditions)).limit(1)
      : await query.limit(1);
    return rows[0] as LastChecked | undefined;
  }

  async updateLastChecked(lastChecked: Omit<LastChecked, 'id' | 'created_at'>): Promise<void> {
    const updated = await this.db
      .update(schema.lastChecked)
      .set({
        type: lastChecked.type,
        key: lastChecked.key,
      })
      .where(eq(schema.lastChecked.type, lastChecked.type))
      .returning();
    if (!updated.length) await this.db.insert(schema.lastChecked).values(lastChecked);
  }

  async getNotifications(
    where: Partial<Notification> & { createdWithinHours?: number } = {},
    order: 'asc' | 'desc' = 'asc',
  ): Promise<Notification[]> {
    const conditions = [];
    if (where.id !== undefined) conditions.push(eq(schema.notifications.id, where.id));
    if (where.contact_id !== undefined) {
      conditions.push(eq(schema.notifications.contact_id, where.contact_id));
    }
    if (where.type !== undefined) conditions.push(eq(schema.notifications.type, where.type));
    if (where.key !== undefined) conditions.push(eq(schema.notifications.key, where.key));
    if (where.message !== undefined) {
      conditions.push(eq(schema.notifications.message, where.message));
    }
    if (where.sent !== undefined) conditions.push(eq(schema.notifications.sent, where.sent));
    if (where.created_at !== undefined) {
      conditions.push(eq(schema.notifications.created_at, where.created_at));
    }
    if (where.createdWithinHours !== undefined) {
      conditions.push(
        sql`${schema.notifications.created_at} >= datetime('now', ${`-${where.createdWithinHours} hours`})`,
      );
    }

    const base = this.db.select().from(schema.notifications);
    const filtered = conditions.length ? base.where(and(...conditions)) : base;
    const rows = await filtered.orderBy(
      order === 'desc'
        ? desc(schema.notifications.created_at)
        : asc(schema.notifications.created_at),
    );
    return rows as Notification[];
  }

  async createNotification(notification: Omit<Notification, 'id' | 'created_at'>): Promise<void> {
    await this.db.insert(schema.notifications).values(notification);
  }

  async updateNotification(
    id: number,
    notification: Partial<Omit<Notification, 'id' | 'created_at'>>,
  ): Promise<void> {
    await this.db
      .update(schema.notifications)
      .set(notification)
      .where(eq(schema.notifications.id, id));
  }

  async getUser(contact_id: number): Promise<SimpleXUser | undefined> {
    const rows = await this.db
      .select()
      .from(schema.users)
      .where(eq(schema.users.contact_id, contact_id))
      .limit(1);
    return rows[0] as SimpleXUser | undefined;
  }

  async getUsers(where: Partial<SimpleXUser> = {}): Promise<SimpleXUser[]> {
    const conditions = [];
    if (where.contact_id !== undefined) {
      conditions.push(eq(schema.users.contact_id, where.contact_id));
    }
    if (where.forum_username !== undefined) {
      conditions.push(
        where.forum_username === null
          ? isNull(schema.users.forum_username)
          : eq(schema.users.forum_username, where.forum_username),
      );
    }
    if (where.forum_user_uid !== undefined) {
      conditions.push(
        where.forum_user_uid === null
          ? isNull(schema.users.forum_user_uid)
          : eq(schema.users.forum_user_uid, where.forum_user_uid),
      );
    }
    if (where.enable_mentions !== undefined) {
      conditions.push(eq(schema.users.enable_mentions, where.enable_mentions));
    }
    if (where.enable_merits !== undefined) {
      conditions.push(eq(schema.users.enable_merits, where.enable_merits));
    }
    if (where.only_direct !== undefined) {
      conditions.push(eq(schema.users.only_direct, where.only_direct));
    }
    if (where.deleted_at !== undefined) {
      conditions.push(
        where.deleted_at === null
          ? isNull(schema.users.deleted_at)
          : eq(schema.users.deleted_at, where.deleted_at),
      );
    }

    const query = this.db.select().from(schema.users);
    const rows = conditions.length ? await query.where(and(...conditions)) : await query;
    return rows as SimpleXUser[];
  }

  async createUser(user: Omit<SimpleXUser, 'created_at' | 'deleted_at'>): Promise<void> {
    await this.db.insert(schema.users).values(user);
  }

  async updateUser(
    contact_id: number,
    user: Partial<Omit<SimpleXUser, 'contact_id' | 'created_at' | 'deleted_at'>>,
  ): Promise<SimpleXUser> {
    const rows = await this.db
      .update(schema.users)
      .set(user)
      .where(eq(schema.users.contact_id, contact_id))
      .returning();
    return rows[0] as SimpleXUser;
  }

  async deleteUser(contact_id: number): Promise<void> {
    await this.db
      .update(schema.users)
      .set({
        enable_mentions: false,
        enable_merits: false,
        deleted_at: sql`CURRENT_TIMESTAMP`,
      })
      .where(eq(schema.users.contact_id, contact_id));
  }

  async createConversation(conversation: Omit<Conversation, 'id' | 'created_at'>): Promise<void> {
    await this.db.insert(schema.conversations).values({
      contact_id: conversation.contact_id,
      data: JSON.stringify(conversation.data),
    });
  }

  async updateConversation(contact_id: number, data: ConversationData): Promise<void> {
    await this.db
      .update(schema.conversations)
      .set({ data: JSON.stringify(data) })
      .where(eq(schema.conversations.contact_id, contact_id));
  }

  async getConversation(contact_id: number): Promise<Conversation | undefined> {
    const rows = await this.db
      .select()
      .from(schema.conversations)
      .where(eq(schema.conversations.contact_id, contact_id))
      .limit(1);
    const conversation = rows[0];

    if (conversation?.data) {
      return { ...conversation, data: JSON.parse(conversation.data) } as Conversation;
    }

    return undefined;
  }

  async deleteConversation(contact_id: number): Promise<void> {
    await this.db
      .delete(schema.conversations)
      .where(eq(schema.conversations.contact_id, contact_id));
  }

  async createTrackedPhrase(
    trackedPhrase: Omit<TrackedPhrase, 'id' | 'created_at'>,
  ): Promise<void> {
    await this.db.insert(schema.trackedPhrases).values({
      contact_id: trackedPhrase.contact_id,
      phrase: trackedPhrase.phrase.toLowerCase(),
    });
  }

  async deleteTrackedPhrase(contact_id: number, phrase: string): Promise<void> {
    await this.db
      .delete(schema.trackedPhrases)
      .where(
        and(
          eq(schema.trackedPhrases.contact_id, contact_id),
          eq(schema.trackedPhrases.phrase, phrase.toLowerCase()),
        ),
      );
  }

  async getTrackedPhrase(contact_id: number, phrase: string): Promise<TrackedPhrase | undefined> {
    const rows = await this.db
      .select()
      .from(schema.trackedPhrases)
      .where(
        and(
          eq(schema.trackedPhrases.contact_id, contact_id),
          eq(schema.trackedPhrases.phrase, phrase.toLowerCase()),
        ),
      )
      .limit(1);
    return rows[0] as TrackedPhrase | undefined;
  }

  async getTrackedPhrases(where: Partial<TrackedPhrase> = {}): Promise<TrackedPhrase[]> {
    const conditions = [];
    if (where.id !== undefined) conditions.push(eq(schema.trackedPhrases.id, where.id));
    if (where.contact_id !== undefined) {
      conditions.push(eq(schema.trackedPhrases.contact_id, where.contact_id));
    }
    if (where.phrase !== undefined) {
      conditions.push(eq(schema.trackedPhrases.phrase, where.phrase));
    }

    const query = this.db.select().from(schema.trackedPhrases);
    const rows = conditions.length ? await query.where(and(...conditions)) : await query;
    return rows as TrackedPhrase[];
  }

  async createTrackedTopic(trackedTopic: Omit<TrackedTopic, 'id' | 'created_at'>): Promise<void> {
    await this.db.insert(schema.trackedTopics).values({
      contact_id: trackedTopic.contact_id,
      topic_id: trackedTopic.topic_id,
    });
  }

  async deleteTrackedTopic(contact_id: number, topic_id: number): Promise<void> {
    await this.db
      .delete(schema.trackedTopics)
      .where(
        and(
          eq(schema.trackedTopics.contact_id, contact_id),
          eq(schema.trackedTopics.topic_id, topic_id),
        ),
      );
  }

  async getTrackedTopic(contact_id: number, topic_id: number): Promise<TrackedTopic | undefined> {
    const rows = await this.db
      .select()
      .from(schema.trackedTopics)
      .where(
        and(
          eq(schema.trackedTopics.contact_id, contact_id),
          eq(schema.trackedTopics.topic_id, topic_id),
        ),
      )
      .limit(1);
    return rows[0] as TrackedTopic | undefined;
  }

  async getTrackedTopics(where: Partial<TrackedTopic> = {}): Promise<TrackedTopic[]> {
    const conditions = [];
    if (where.id !== undefined) conditions.push(eq(schema.trackedTopics.id, where.id));
    if (where.contact_id !== undefined) {
      conditions.push(eq(schema.trackedTopics.contact_id, where.contact_id));
    }
    if (where.topic_id !== undefined) {
      conditions.push(eq(schema.trackedTopics.topic_id, where.topic_id));
    }

    const query = this.db.select().from(schema.trackedTopics);
    const rows = conditions.length ? await query.where(and(...conditions)) : await query;
    return rows as TrackedTopic[];
  }

  async createIgnoredTopic(ignoredTopic: Omit<IgnoredTopic, 'id' | 'created_at'>): Promise<void> {
    await this.db.insert(schema.ignoredTopics).values({
      contact_id: ignoredTopic.contact_id,
      topic_id: ignoredTopic.topic_id,
    });
  }

  async deleteIgnoredTopic(contact_id: number, topic_id: number): Promise<void> {
    await this.db
      .delete(schema.ignoredTopics)
      .where(
        and(
          eq(schema.ignoredTopics.contact_id, contact_id),
          eq(schema.ignoredTopics.topic_id, topic_id),
        ),
      );
  }

  async getIgnoredTopic(contact_id: number, topic_id: number): Promise<IgnoredTopic | undefined> {
    const rows = await this.db
      .select()
      .from(schema.ignoredTopics)
      .where(
        and(
          eq(schema.ignoredTopics.contact_id, contact_id),
          eq(schema.ignoredTopics.topic_id, topic_id),
        ),
      )
      .limit(1);
    return rows[0] as IgnoredTopic | undefined;
  }

  async getIgnoredTopics(where: Partial<IgnoredTopic> = {}): Promise<IgnoredTopic[]> {
    const conditions = [];
    if (where.id !== undefined) conditions.push(eq(schema.ignoredTopics.id, where.id));
    if (where.contact_id !== undefined) {
      conditions.push(eq(schema.ignoredTopics.contact_id, where.contact_id));
    }
    if (where.topic_id !== undefined) {
      conditions.push(eq(schema.ignoredTopics.topic_id, where.topic_id));
    }

    const query = this.db.select().from(schema.ignoredTopics);
    const rows = conditions.length ? await query.where(and(...conditions)) : await query;
    return rows as IgnoredTopic[];
  }

  async createTrackedUser(trackedUser: Omit<TrackedUser, 'id' | 'created_at'>): Promise<void> {
    await this.db.insert(schema.trackedUsers).values({
      contact_id: trackedUser.contact_id,
      username: trackedUser.username.toLowerCase(),
    });
  }

  async deleteTrackedUser(contact_id: number, username: string): Promise<void> {
    await this.db
      .delete(schema.trackedUsers)
      .where(
        and(
          eq(schema.trackedUsers.contact_id, contact_id),
          eq(schema.trackedUsers.username, username.toLowerCase()),
        ),
      );
  }

  async getTrackedUser(contact_id: number, username: string): Promise<TrackedUser | undefined> {
    const rows = await this.db
      .select()
      .from(schema.trackedUsers)
      .where(
        and(
          eq(schema.trackedUsers.contact_id, contact_id),
          eq(schema.trackedUsers.username, username.toLowerCase()),
        ),
      )
      .limit(1);
    return rows[0] as TrackedUser | undefined;
  }

  async getTrackedUsers(where: Partial<TrackedUser> = {}): Promise<TrackedUser[]> {
    const conditions = [];
    if (where.id !== undefined) conditions.push(eq(schema.trackedUsers.id, where.id));
    if (where.contact_id !== undefined) {
      conditions.push(eq(schema.trackedUsers.contact_id, where.contact_id));
    }
    if (where.username !== undefined) {
      conditions.push(eq(schema.trackedUsers.username, where.username));
    }

    const query = this.db.select().from(schema.trackedUsers);
    const rows = conditions.length ? await query.where(and(...conditions)) : await query;
    return rows as TrackedUser[];
  }

  async createIgnoredUser(ignoredUser: Omit<IgnoredUser, 'id' | 'created_at'>): Promise<void> {
    await this.db.insert(schema.ignoredUsers).values({
      contact_id: ignoredUser.contact_id,
      username: ignoredUser.username.toLowerCase(),
    });
  }

  async deleteIgnoredUser(contact_id: number, username: string): Promise<void> {
    await this.db
      .delete(schema.ignoredUsers)
      .where(
        and(
          eq(schema.ignoredUsers.contact_id, contact_id),
          eq(schema.ignoredUsers.username, username.toLowerCase()),
        ),
      );
  }

  async getIgnoredUser(contact_id: number, username: string): Promise<IgnoredUser | undefined> {
    const rows = await this.db
      .select()
      .from(schema.ignoredUsers)
      .where(
        and(
          eq(schema.ignoredUsers.contact_id, contact_id),
          eq(schema.ignoredUsers.username, username.toLowerCase()),
        ),
      )
      .limit(1);
    return rows[0] as IgnoredUser | undefined;
  }

  async getIgnoredUsers(where: Partial<IgnoredUser> = {}): Promise<IgnoredUser[]> {
    const conditions = [];
    if (where.id !== undefined) conditions.push(eq(schema.ignoredUsers.id, where.id));
    if (where.contact_id !== undefined) {
      conditions.push(eq(schema.ignoredUsers.contact_id, where.contact_id));
    }
    if (where.username !== undefined) {
      conditions.push(eq(schema.ignoredUsers.username, where.username));
    }

    const query = this.db.select().from(schema.ignoredUsers);
    const rows = conditions.length ? await query.where(and(...conditions)) : await query;
    return rows as IgnoredUser[];
  }
}

export default Db;
