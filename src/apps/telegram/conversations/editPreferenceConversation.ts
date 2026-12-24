import {
  addUserAlternativeUsername,
  findUserByTelegramId,
  updateUserByTelegramId,
} from '##/domain/users/users';
import logger from '##/platform/logger';

import { replyTemporarily, temporaryHint } from '../feedback';
import { replyHtmlMenuFromConversation } from '../menus/menu-utils';
import {
  altUsernamesMenu,
  altUsernamesMenuHtml,
  minPostsMenu,
  minPostsMenuHtml,
  previewLengthMenu,
  previewLengthMenuHtml,
} from '../menus/preferencesMenu';
import type IMenuContext from '../types/IMenuContext';
import { askPrompt, isValidForumUsername, type PromptConversation } from './prompt';

export const preferenceButtonPattern = /^pref-edit:/;

export async function expiredPreferenceButton(ctx: IMenuContext) {
  await ctx.answerCallbackQuery('This prompt expired. Use /menu to start again.');
}

const prompts = {
  postLength: [
    '📏 Preview length\n\nSend a whole number from 0 to 1000.',
    previewLengthMenuHtml,
    previewLengthMenu,
  ],
  minPosts: [
    '🛡️ Min author posts\n\nOnly get tracked board notifications from authors with at least this many posts — useful for filtering out new spam accounts.\n\nSend a non-negative whole number.',
    minPostsMenuHtml,
    minPostsMenu,
  ],
  altUsername: [
    '🏷️ Alternative username\n\nAdd an alias that will trigger notifications when someone mentions it.\n\nSend a BitcoinTalk username (up to 25 characters).',
    altUsernamesMenuHtml,
    altUsernamesMenu,
  ],
} as const;

export type PreferenceKind = keyof typeof prompts;

async function collectAndSave(
  conversation: PromptConversation,
  start: IMenuContext,
  kind: PreferenceKind,
): Promise<string | undefined> {
  const telegramId = String(start.chat.id);
  const promptOptions = {
    callbackPrefix: 'pref-edit:',
    buttonPattern: preferenceButtonPattern,
    onExpired: expiredPreferenceButton,
    activeInChatMessage: 'Another preference update is active in this chat.',
  };

  while (true) {
    const text = await askPrompt(conversation, start, prompts[kind][0], [], promptOptions);
    if (text === null) return;

    switch (kind) {
      case 'postLength':
      case 'minPosts': {
        const value = Number(text);
        const length = kind === 'postLength';
        if (
          !/^\d+$/.test(text) ||
          !Number.isSafeInteger(value) ||
          value > (length ? 1000 : 2147483647)
        ) {
          await temporaryHint(
            conversation,
            length
              ? 'Choose a whole number from 0 to 1000.'
              : 'Enter a non-negative whole number up to 2147483647.',
          );
          continue;
        }
        const saved = await conversation.external(async () => {
          if (!(await findUserByTelegramId(telegramId))) return false;
          await updateUserByTelegramId(
            telegramId,
            length ? { post_length: value } : { min_tracked_board_posts: value },
          );
          return true;
        });
        if (!saved) return 'Run /start before changing preferences.';
        return length
          ? `✅ Preview length set to ${value}.`
          : `✅ Minimum author post count set to ${value}.`;
      }
      case 'altUsername': {
        if (!isValidForumUsername(text)) {
          await temporaryHint(
            conversation,
            'Send a forum username of up to 25 characters. Leave out the profile URL.',
          );
          continue;
        }
        return conversation.external(async (ctx) => {
          const result = await addUserAlternativeUsername(telegramId, text);
          if (result.status === 'not_found') {
            return 'Run /start before adding alternative usernames.';
          }
          ctx.session.alternative_usernames = result.usernames;
          if (result.status === 'already_exists') {
            return `“${text}” is already in your alternative usernames.`;
          }
          if (result.status === 'limit_reached') {
            return 'You reached the limit of 5 alternative usernames.';
          }
          return `✅ Added alternative username “${text}”.`;
        });
      }
    }
  }
}

export async function editPreferenceConversation(
  conversation: PromptConversation,
  start: IMenuContext,
  kind: PreferenceKind,
) {
  let feedback: string | undefined;
  try {
    feedback = await collectAndSave(conversation, start, kind);
  } catch (error) {
    logger.error({ error, kind, chatId: start.chat.id }, 'Preference update failed');
    feedback = 'Could not update this setting. Please try again.';
  }

  if (feedback) {
    await conversation.external((ctx) =>
      replyTemporarily(ctx, feedback!).catch((error) =>
        logger.warn({ error }, 'Preference feedback failed'),
      ),
    );
  }

  const [, html, menu] = prompts[kind];
  try {
    await replyHtmlMenuFromConversation(conversation, start, html, menu);
  } catch (error) {
    logger.error({ error, kind }, 'Could not refresh preference menu');
    await start.reply('Could not refresh your settings. Use /menu to reopen it.', {
      message_thread_id: start.msg?.message_thread_id,
    });
  }
}
