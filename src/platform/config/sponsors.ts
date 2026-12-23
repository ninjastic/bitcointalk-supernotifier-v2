import { readFileSync } from 'node:fs';
import { z } from 'zod';

import defaults from '../../../sponsors.example.json';
import logger from '##/platform/logger';

const messages = z.array(z.string().trim().min(1));
const schema = z.object({ telegram: messages, simplex: messages }).strict();

export function createSponsorPicker(file = 'sponsors.json', now = Date.now) {
  let config = defaults;
  let nextCheck = 0;
  let warned = false;
  const positions = {
    telegram: new Map<string | number, number>(),
    simplex: new Map<string | number, number>(),
  };

  return (channel: keyof typeof defaults, recipient: string | number): string => {
    const time = now();
    if (time >= nextCheck) {
      nextCheck = time + 5000;
      try {
        const parsed = schema.parse(JSON.parse(readFileSync(file, 'utf8')));
        config = { telegram: parsed.telegram, simplex: parsed.simplex };
        warned = false;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          config = defaults;
          warned = false;
        } else if (!warned) {
          logger.warn(
            { error, file },
            'Cannot load sponsor messages, keeping previous configuration',
          );
          warned = true;
        }
      }
    }

    const list = config[channel];
    if (!list.length) return '';
    const index = positions[channel].get(recipient) ?? 0;
    positions[channel].set(recipient, index + 1);
    return list[index % list.length];
  };
}

export const getSponsorPhrase = createSponsorPicker();
