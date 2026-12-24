import { Menu } from '@grammyjs/menu';

import { topicsAvailableFor } from '##/domain/notifications/telegram-topics';
import { findUserByTelegramId, updateUserNotification } from '##/domain/users/users';

import type IMenuContext from '../types/IMenuContext';

import { editHtml } from './menu-utils';

export const NOTIFICATIONS_MENU_HTML =
  '<b>Notifications</b>\n\nEnable or disable specific notifications.';

export const NOTIFICATION_STYLE_MENU_HTML =
  '<b>Notification style</b>\n\nNew notifications use rich Telegram formatting. They are disabled by default for compatibility.';

type NotificationField =
  | 'mentions'
  | 'merits'
  | 'modlogs'
  | 'track_topics'
  | 'onlyDirectMentions'
  | 'ignoreNestedQuotes'
  | 'newNotifications';

async function toggleNotification(ctx: IMenuContext, field: NotificationField) {
  const enabled = !ctx.session[field];
  await updateUserNotification(String(ctx.chat.id), field, enabled);
  ctx.session[field] = enabled;
  ctx.menu.update();
  await ctx.answerCallbackQuery(enabled ? 'Enabled' : 'Disabled');
}

const notificationsMenu = new Menu<IMenuContext>('ntm', { autoAnswer: false })
  .text(
    (ctx) => (ctx.session.mentions ? '✅ Mentions' : '🚫 Mentions'),
    (ctx) => toggleNotification(ctx, 'mentions'),
  )
  .row()
  .text(
    (ctx) => (ctx.session.merits ? '✅ Merits' : '🚫 Merits'),
    (ctx) => toggleNotification(ctx, 'merits'),
  )
  .row()
  .text(
    (ctx) => (ctx.session.modlogs ? '✅ ModLogs' : '🚫 ModLogs'),
    (ctx) => toggleNotification(ctx, 'modlogs'),
  )
  .row()
  .text(
    (ctx) => (ctx.session.track_topics ? '✅ Auto-Track Own Topics' : '🚫 Auto-Track Own Topics'),
    (ctx) => toggleNotification(ctx, 'track_topics'),
  )
  .row()
  .text(
    (ctx) =>
      ctx.session.onlyDirectMentions ? '✅ Only Direct Mentions' : '🚫 Only Direct Mentions',
    (ctx) => toggleNotification(ctx, 'onlyDirectMentions'),
  )
  .row()
  .text(
    (ctx) =>
      ctx.session.ignoreNestedQuotes ? '✅ Ignore Nested Quotes' : '🚫 Ignore Nested Quotes',
    (ctx) => toggleNotification(ctx, 'ignoreNestedQuotes'),
  )
  .row()
  .dynamic(async (ctx, range) => {
    const chatId = String(ctx.chat.id);
    if (ctx.chat.type !== 'private' || !topicsAvailableFor(chatId) || !ctx.me.has_topics_enabled)
      return;
    const user = await findUserByTelegramId(chatId);
    if (!user?.user_id || !user.username || user.is_group || user.blocked) return;
    range
      .text(
        user.enable_topics ? '✅ Topic Organization' : '🚫 Topic Organization',
        async (menuCtx) => {
          await updateUserNotification(chatId, 'topics', !user.enable_topics);
          menuCtx.menu.update();
          await menuCtx.answerCallbackQuery(user.enable_topics ? 'Disabled' : 'Enabled');
        },
      )
      .row();
  })
  .back('↩ Go Back', async (ctx) => {
    await ctx.answerCallbackQuery();
    await editHtml(ctx, '<b>Notification settings</b>\n\nManage global notification preferences.');
  });

export const notificationStyleMenu = new Menu<IMenuContext>('nsm', { autoAnswer: false })
  .text(
    (ctx) => (ctx.session.newNotifications ? '✅ New notifications' : '🚫 New notifications'),
    (ctx) => toggleNotification(ctx, 'newNotifications'),
  )
  .row()
  .back('↩ Go Back', async (ctx) => {
    await ctx.answerCallbackQuery();
    await editHtml(ctx, '<b>Notification settings</b>\n\nManage global notification preferences.');
  });

export default notificationsMenu;
