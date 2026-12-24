import type { CommandContext } from 'grammy';

import logger from '##/platform/logger';

import type IMenuContext from '../types/IMenuContext';

import { replyTemporarily } from '../feedback';
import { mainMenu } from '../menus/mainMenu';
import { mainMenuHtml, replyHtmlMenu, sendHtmlMenuToGeneral } from '../menus/menu-utils';

export const TOPIC_MENU_NOTICE_SECONDS = 15;

export function isPrivateTopicMessage(ctx: IMenuContext): boolean {
  return (
    ctx.chat.type === 'private' &&
    Boolean(ctx.msg?.is_topic_message && ctx.msg.message_thread_id !== undefined)
  );
}

async function menuCommand(ctx: CommandContext<IMenuContext>): Promise<void> {
  const html = mainMenuHtml(ctx);
  if (isPrivateTopicMessage(ctx)) {
    await replyTemporarily(
      ctx,
      '/menu lives in the "All" tab. I opened it there for you.',
      undefined,
      TOPIC_MENU_NOTICE_SECONDS,
    ).catch((error) =>
      logger.warn({ error, chatId: ctx.chat.id }, 'Could not send /menu topic notice'),
    );
    await sendHtmlMenuToGeneral(ctx, html, mainMenu);
    return;
  }

  await replyHtmlMenu(ctx, html, mainMenu);
}

export default menuCommand;
