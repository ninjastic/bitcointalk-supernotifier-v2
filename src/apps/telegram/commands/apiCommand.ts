import type { HearsContext } from 'grammy';

import { createNotificationApiKey, findNotificationApiKey } from '##/domain/users/api-keys';

import type IMenuContext from '../types/IMenuContext';

async function apiCommand(ctx: HearsContext<IMenuContext>): Promise<void> {
  const apiKeyExists = await findNotificationApiKey({
    telegram_id: String(ctx.chat.id),
  });

  if (apiKeyExists) {
    await ctx.reply(`<b>API Key:</b>\n\n<code>${apiKeyExists.api_key}</code>`, {
      parse_mode: 'HTML',
    });
    return;
  }

  const newApiKey = await createNotificationApiKey(String(ctx.chat.id));
  await ctx.reply(`<b>API Key:</b>\n\n<code>${newApiKey.api_key}</code>`, { parse_mode: 'HTML' });
}

export default apiCommand;
