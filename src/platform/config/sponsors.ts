import { readFileSync, statSync } from 'node:fs';
import { z } from 'zod';

import logger from '##/platform/logger';

const messages = z.array(z.string().trim().min(1));
const schema = z.object({ telegram: messages, simplex: messages }).strict();

type SponsorConfig = z.infer<typeof schema>;
type SponsorChannel = keyof SponsorConfig;

const empty: SponsorConfig = { telegram: [], simplex: [] };

export function createSponsorPicker(file = 'sponsors.json', now = Date.now) {
  let config: SponsorConfig = empty;
  let nextCheck = 0;
  let lastMtimeMs: number | null = null;
  let lastSize: number | null = null;
  let warned = false;
  const positions = {
    telegram: new Map<string | number, number>(),
    simplex: new Map<string | number, number>(),
  };

  return (channel: SponsorChannel, recipient: string | number): string => {
    const time = now();
    if (time >= nextCheck) {
      nextCheck = time + 5000;
      try {
        const { mtimeMs, size } = statSync(file);
        if (mtimeMs !== lastMtimeMs || size !== lastSize) {
          const parsed = schema.parse(JSON.parse(readFileSync(file, 'utf8')));
          config = { telegram: parsed.telegram, simplex: parsed.simplex };
          lastMtimeMs = mtimeMs;
          lastSize = size;
          warned = false;
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          config = empty;
          lastMtimeMs = null;
          lastSize = null;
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
