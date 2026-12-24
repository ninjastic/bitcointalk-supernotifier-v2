import type { Conversation } from '@grammyjs/conversations';
import { InlineKeyboard } from 'grammy';

import logger from '##/platform/logger';

import { scheduleDeletion, temporaryHint } from '../feedback';
import type IMenuContext from '../types/IMenuContext';

export type PromptConversation = Conversation<IMenuContext, IMenuContext>;
export type Choice = [label: string, value: string];

export const PROMPT_TIMEOUT_SECONDS = 5 * 60;

export const DEFAULT_TRACKING_PREFIX = 'track-add:';
export const DEFAULT_TRACKING_PATTERN = /^(?:track-add:|(?:tbc|tbx|tuc|tux|ibc|ibx)\/)/;

export interface AskPromptOptions {
  callbackPrefix?: string;
  buttonPattern?: RegExp;
  onExpired?: (ctx: IMenuContext) => Promise<void>;
  activeInChatMessage?: string;
  staleThreadMessage?: string;
  staleReplyMessage?: string;
}

export function forumId(text: string, kind: 'board' | 'topic'): number | null {
  const match = text.match(
    /^(?:https?:\/\/)?(?:www\.)?bitcointalk\.org\/index\.php\?(topic|board)=(\d+)(?:\.[\w-]+)?(?:[;#&][^\s]*)?$/i,
  );
  if (match && match[1].toLowerCase() !== kind) return null;
  const digits = match?.[2] ?? text;
  if (!/^\d+$/.test(digits)) return null;
  const id = Number(digits);
  return id > 0 && id <= 2147483647 ? id : null;
}

export function isValidForumUsername(text: string): boolean {
  return Boolean(text) && text.length <= 25 && !/[\r\n]|https?:\/\/|bitcointalk\.org\//i.test(text);
}

export async function askPrompt(
  conversation: PromptConversation,
  start: IMenuContext,
  text: string,
  choices: Choice[] = [],
  options: AskPromptOptions = {},
): Promise<string | null> {
  const callbackPrefix = options.callbackPrefix ?? DEFAULT_TRACKING_PREFIX;
  const buttonPattern = options.buttonPattern ?? DEFAULT_TRACKING_PATTERN;
  const onExpired =
    options.onExpired ??
    (async (ctx: IMenuContext) => {
      await ctx.answerCallbackQuery('This prompt expired. Use /menu to start again.');
    });
  const activeInChatMessage =
    options.activeInChatMessage ?? 'Another tracking request is active in this chat.';
  const staleThreadMessage =
    options.staleThreadMessage ??
    'Your tracking prompt is in another topic. Return there or send /menu to start again here.';
  const staleReplyMessage =
    options.staleReplyMessage ??
    'Send a new message or reply directly to the current tracking prompt.';

  const group = start.chat.type !== 'private';
  const thread = start.msg?.message_thread_id;
  const promptId = await conversation.external(async (ctx) => {
    const keyboard = new InlineKeyboard();
    for (const [label, value] of choices) keyboard.text(label, callbackPrefix + value).row();
    keyboard.text('Cancel', callbackPrefix + 'cancel');
    const prompt = await ctx.reply(
      group && !choices.length ? text + '\n\nReply directly to this message.' : text,
      { reply_markup: keyboard, message_thread_id: thread },
    );
    // Remove abandoned prompts even when no further update arrives.
    await scheduleDeletion(start.chat.id, prompt.message_id, PROMPT_TIMEOUT_SECONDS).catch(
      (error) =>
        logger.warn(
          { error, promptId: prompt.message_id },
          'Could not schedule tracking prompt cleanup',
        ),
    );
    return prompt.message_id;
  });

  const input = await conversation.wait({ maxMilliseconds: PROMPT_TIMEOUT_SECONDS * 1000 });
  const data = input.callbackQuery?.data;
  const message = input.message;
  const reply = message?.reply_to_message;
  const replyId = reply?.message_id;
  const directReply = replyId === promptId;
  const value = message?.text?.trim() ?? '';
  const command = value.match(/^\/(\w+)(?:@(\w+))?(?:\s|$)/);
  const incomingThread = input.msg?.message_thread_id;
  const sameThread =
    incomingThread === thread ||
    (!thread && !input.msg?.is_topic_message && directReply) ||
    (!group && incomingThread === undefined && directReply);
  if (input.from?.id !== start.from.id || (group && !sameThread)) {
    if (input.callbackQuery) {
      await input.answerCallbackQuery(activeInChatMessage);
    }
    return conversation.skip();
  }

  const clean = () =>
    start.api.deleteMessage(start.chat.id, promptId).catch(() => {
      // The delayed cleanup job will retry if immediate deletion fails.
    });
  if (data && buttonPattern.test(data)) {
    const action = data.slice(callbackPrefix.length);
    if (
      !data.startsWith(callbackPrefix) ||
      !sameThread ||
      input.callbackQuery.message?.message_id !== promptId ||
      (action !== 'cancel' && !choices.some(([, option]) => option === action))
    ) {
      await onExpired(input);
      return conversation.skip();
    }
    await input.answerCallbackQuery().catch(() => {});
    await clean();
    return action === 'cancel' ? null : action;
  }
  if (command?.[2] && command[2].toLowerCase() !== start.me.username.toLowerCase()) {
    return conversation.skip();
  }
  if (
    data ||
    command ||
    message?.entities?.some((e) => e.type === 'bot_command' && e.offset === 0)
  ) {
    await clean();
    if (command?.[1] === 'cancel') return null;
    // Let ordinary commands (including /menu) and navigation run normally.
    return conversation.halt({ next: true });
  }
  if (!message || (group && !directReply)) return conversation.skip();
  if (!sameThread) {
    await temporaryHint(conversation, staleThreadMessage);
    return conversation.skip();
  }
  // A topic creation service message can have a chat-local message ID.
  // Same-thread input referring to it is an ordinary message.
  const topicRoot = thread !== undefined && (replyId === thread || !!reply?.forum_topic_created);
  if (reply && !directReply && !topicRoot) {
    await temporaryHint(conversation, staleReplyMessage);
    return conversation.skip();
  }
  if (choices.length) {
    await temporaryHint(conversation, 'Choose an option above or tap Cancel.');
    return conversation.skip();
  }
  await clean();
  return value;
}
