import type { Element } from 'domhandler';
import type { NewModLog } from '##/platform/db/types';

import { load } from 'cheerio';

import type { ModLogType } from './modlog';

const MESSAGE_TYPE_MAP: Record<string, ModLogType> = {
  'Remove topic:': 'remove_topic',
  'Delete reply:': 'delete_reply',
  'Nuke user:': 'nuke_user',
  'Autoban user:': 'autoban_user',
  'Sigban applied:': 'sig_ban',
  'Sigban removed:': 'sig_ban_removed',
};

function getMessageType(message: string): ModLogType | undefined {
  for (const [prefix, type] of Object.entries(MESSAGE_TYPE_MAP)) {
    if (message.startsWith(prefix)) {
      return type;
    }
  }
  return undefined;
}

export function getNewModlogPrefixLength(previous: string[], current: string[]): number {
  const maxOverlap = Math.min(previous.length, current.length);

  for (let overlap = maxOverlap; overlap >= 0; overlap--) {
    const currentStart = current.length - overlap;
    const matches = previous
      .slice(0, overlap)
      .every((fingerprint, index) => current[currentStart + index] === fingerprint);

    if (matches) {
      return currentStart;
    }
  }

  return current.length;
}

export function parseModLogElement(element: Element): NewModLog {
  const $ = load(element);

  const topic = $('a:nth-child(2)');
  const user = $('a[href*=";u="]').last();

  const topicUrl = topic.attr('href') ?? '';
  const userUrl = user.attr('href') ?? '';

  const topicId = Number(topicUrl.match(/\?topic=(\d+)/i)?.[1]) || null;
  const userId = Number(userUrl.match(/;u=(\d+)/i)?.[1]) || 0;

  const message = $(element).text().trim();
  const postId = Number(message.match(/.*\(message #(\d+)\)/)?.[1]) || null;
  const title = $('i').text();

  const type = getMessageType(message);

  if (!type) {
    throw new Error(`Unknown modlog message type: ${message}`);
  }

  return {
    type,
    post_id: postId,
    topic_id: topicId,
    user_id: userId,
    title,
    notified: false,
    notified_to: [],
    checked: false,
  };
}
