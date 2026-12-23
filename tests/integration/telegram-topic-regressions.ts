// Only run from the integration runner against disposable services. Telegram is stubbed.
import assert from 'node:assert/strict';
import { Api, Context } from 'grammy';
import type { Menu } from '@grammyjs/menu';
import type IMenuContext from '##/apps/telegram/types/IMenuContext';
import { hardResetConfirmInlineMenu } from '##/apps/telegram/commands/hardresetCommand';
import { mainMenu } from '##/apps/telegram/menus/mainMenu';
import notificationsMenu from '##/apps/telegram/menus/notificationsMenu';
import { pool } from '##/platform/db/client';
import { getTelegramTopicThread } from '##/domain/notifications/telegram-topics';
import { clearTopicCreateCooldowns, sendRichTelegramMessage } from '##/apps/telegram/send';
import { findUserByTelegramId, updateUserNotification } from '##/domain/users/users';

function buildMenuContext(chatId: number, chatType: 'private' | 'group' = 'private') {
  const api = new Api('123:test');
  api.config.use(async () => ({ ok: true, result: true }) as never);
  const callback = {
    id: '1',
    data: '',
    from: { id: chatId, first_name: 'Test', is_bot: false },
    message: { message_id: 123, chat: { id: chatId, type: chatType }, date: 1 },
    chat_instance: '1',
  };
  const ctx = Object.assign(
    new Context({ update_id: 1, callback_query: callback } as never, api, {
      id: 123,
      has_topics_enabled: true,
    } as never),
    { session: {}, conversation: { exitAll: async () => {} } },
  ) as unknown as IMenuContext;
  return { callback, ctx };
}

async function renderMenuButtons(
  menu: Menu<IMenuContext>,
  chatId = 901,
  chatType: 'private' | 'group' = 'private',
) {
  const { callback, ctx } = buildMenuContext(chatId, chatType);
  const keyboard = await (
    menu as unknown as {
      render(ctx: IMenuContext): Promise<{ text: string; callback_data: string }[][]>;
    }
  ).render(ctx);
  return { callback, ctx, buttons: keyboard.flat() };
}

// Run the real menu handler with a local API transformer for all Telegram calls.
async function pressButton(menu: Menu<IMenuContext>, label: string, chatId = 901) {
  const { callback, ctx, buttons } = await renderMenuButtons(menu, chatId);
  const button = buttons.find((entry) => entry.text === label);
  assert.ok(button, label);
  callback.data = button.callback_data;
  const root = menu === notificationsMenu ? mainMenu : menu;
  await root.middleware()(ctx, async () => {
    throw new Error('Unhandled menu callback');
  });
}

const meritJob = () => ({
  name: 'sendMeritNotification',
  progress: 0,
  updateProgress: async () => {},
});

const mentionJob = () => ({
  name: 'sendMentionNotification',
  progress: 0,
  updateProgress: async () => {},
});

export async function telegramTopicRegressions() {
  const previous = process.env.TELEGRAM_NOTIFICATION_TOPICS;
  const audience = ['901', '902', '903', '904', '905', '906'];
  process.env.TELEGRAM_NOTIFICATION_TOPICS = audience.join(',');
  clearTopicCreateCooldowns();
  try {
    await pool.query(`
      INSERT INTO users(telegram_id, user_id, username, alternative_usernames, enable_mentions,
                        enable_merits, blocked, is_group)
      SELECT n, CASE WHEN n <> 906 THEN n END, 'Tester', '{}', false, false,
             n=903, n=904 FROM generate_series(901,906) n
    `);
    const topicCount = async (chatId: string) =>
      (await pool.query('SELECT telegram_id FROM telegram_topics WHERE telegram_id=$1', [chatId]))
        .rowCount;
    // New users start opted out with no topic rows.
    assert.equal((await findUserByTelegramId('901')).enable_topics, false);
    assert.equal(await topicCount('901'), 0);

    // Blocked, group and unconfigured accounts do not see the toggle button.
    for (const [id, chatType] of [
      [903, 'private'],
      [904, 'private'],
      [904, 'group'],
      [906, 'private'],
    ] as const) {
      const { buttons } = await renderMenuButtons(notificationsMenu, id, chatType);
      assert.ok(!buttons.some((entry) => entry.text.includes('Topic Organization')));
    }

    // Opting in sets enable_topics without eagerly creating empty topics.
    await pressButton(notificationsMenu, '🚫 Topic Organization Disabled', 901);
    assert.equal((await findUserByTelegramId('901')).enable_topics, true);
    assert.equal(await topicCount('901'), 0);

    const created: { chat: string; name: string; thread: number }[] = [];
    const sent: { chat: string; thread: number | undefined }[] = [];
    let nextThread = 11;
    let failMissingOnce = false;
    const bot = {
      instance: {
        isInited: () => true,
        botInfo: { has_topics_enabled: true },
        api: {
          createForumTopic: async (chat: string, name: string) => {
            const thread = chat === '902' ? 11 : nextThread++;
            created.push({ chat, name, thread });
            return { message_thread_id: thread, name, icon_color: 0x6fb9f0 };
          },
          sendMessage: async (
            chat: string,
            _text: string,
            options: { message_thread_id?: number },
          ) => {
            if (failMissingOnce && options.message_thread_id) {
              failMissingOnce = false;
              throw { error_code: 400, description: 'Bad Request: message thread not found' };
            }
            sent.push({ chat, thread: options.message_thread_id });
            return { message_id: 50 };
          },
        },
      },
    } as never;

    // First merit lazily creates thread 11; second reuses it.
    await sendRichTelegramMessage(bot, '901', 'merit 1', meritJob());
    await sendRichTelegramMessage(bot, '901', 'merit 2', meritJob());
    assert.deepEqual(created, [{ chat: '901', name: '⭐ Merits', thread: 11 }]);
    assert.equal(await getTelegramTopicThread('901', 'merits'), 11);

    // Concurrent first mentions create only one topic.
    await Promise.all([
      sendRichTelegramMessage(bot, '901', 'mention 1', mentionJob()),
      sendRichTelegramMessage(bot, '901', 'mention 2', mentionJob()),
    ]);
    assert.equal(created.filter((entry) => entry.name === '💬 Mentions').length, 1);
    assert.equal(await getTelegramTopicThread('901', 'mentions'), 12);

    // Toggling off delivers to General while preserving mappings; toggling back reuses thread 11.
    await pressButton(notificationsMenu, '✅ Topic Organization Enabled', 901);
    await sendRichTelegramMessage(bot, '901', 'general', meritJob());
    assert.equal(await topicCount('901'), 2);
    await pressButton(notificationsMenu, '🚫 Topic Organization Disabled', 901);
    await sendRichTelegramMessage(bot, '901', 'reused', meritJob());
    assert.equal(created.length, 2);

    // Identical numeric thread IDs across different chats must not collide.
    await updateUserNotification('902', 'topics', true);
    await sendRichTelegramMessage(bot, '902', 'chat 902 merit', meritJob());
    assert.equal(await getTelegramTopicThread('902', 'merits'), 11);

    // The first alert recreates the deleted thread and the next alert reuses it.
    failMissingOnce = true;
    await sendRichTelegramMessage(bot, '901', 'recreated', meritJob());
    assert.equal(await getTelegramTopicThread('901', 'merits'), 13);
    await sendRichTelegramMessage(bot, '901', 'reused', meritJob());
    assert.equal(await getTelegramTopicThread('901', 'merits'), 13);

    assert.deepEqual(sent, [
      { chat: '901', thread: 11 },
      { chat: '901', thread: 11 },
      { chat: '901', thread: 12 },
      { chat: '901', thread: 12 },
      { chat: '901', thread: undefined },
      { chat: '901', thread: 11 },
      { chat: '902', thread: 11 },
      { chat: '901', thread: 13 },
      { chat: '901', thread: 13 },
    ]);

    // Hard reset clears 901's mappings and resets enable_topics without touching 902.
    await pressButton(hardResetConfirmInlineMenu, 'Yes, I want to delete everything', 901);
    assert.equal(await getTelegramTopicThread('901', 'merits'), undefined);
    assert.equal(await topicCount('901'), 0);
    assert.equal((await findUserByTelegramId('901')).enable_topics, false);
    assert.equal(await getTelegramTopicThread('902', 'merits'), 11);
    assert.equal(await topicCount('905'), 0);
  } finally {
    clearTopicCreateCooldowns();
    if (previous === undefined) delete process.env.TELEGRAM_NOTIFICATION_TOPICS;
    else process.env.TELEGRAM_NOTIFICATION_TOPICS = previous;
    await pool.query('DELETE FROM users WHERE telegram_id = ANY($1::bigint[])', [audience]);
  }
}
