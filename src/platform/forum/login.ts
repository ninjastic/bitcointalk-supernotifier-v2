import type { AxiosRequestConfig } from 'axios';
import { load, type CheerioAPI } from 'cheerio';

import logger from '##/platform/logger';

import api from './http';

let loginPromise: Promise<void> | undefined;
let sessionVersion = 0;

function extractCookiePairs(setCookies: string[]): string[] {
  return setCookies
    .map((cookie) => cookie.split(';')[0]?.trim() ?? '')
    .filter((pair) => pair.includes('='));
}

function hasForumAuthCookie(cookiePairs: string[]): boolean {
  return cookiePairs.some((pair) => {
    const separatorIndex = pair.indexOf('=');
    const name = pair.slice(0, separatorIndex);
    const value = pair.slice(separatorIndex + 1);
    return /^SMFCookie/i.test(name) && value.length > 0 && value.toLowerCase() !== 'deleted';
  });
}

async function performForumLogin(page?: string): Promise<void> {
  logger.info(
    { reason: page ? 'missing #hellomember' : 'startup', page },
    '[ForumLogin] Trying to log in for cookies.',
  );

  const bodyFormData = new FormData();

  bodyFormData.append('user', process.env.BITCOINTALK_USER ?? '');
  bodyFormData.append('passwrd', process.env.BITCOINTALK_PASSWORD ?? '');
  bodyFormData.append('cookieneverexp', 'on');
  bodyFormData.append('hash_passwrd', '');
  bodyFormData.append('totp_value', '');

  const response = await fetch(
    `https://bitcointalk.org/index.php?action=login2;ccode=${process.env.BITCOINTALK_BYPASS_CAPTCHA_CODE ?? ''}`,
    { method: 'POST', body: bodyFormData, redirect: 'manual' },
  );

  const cookiePairs = extractCookiePairs(response.headers.getSetCookie());

  if (response.status >= 200 && response.status < 400 && hasForumAuthCookie(cookiePairs)) {
    api.defaults.headers.Cookie = cookiePairs.join('; ');
    sessionVersion++;
    logger.info('[ForumLogin] Authentication succeeded.');
    return;
  }

  logger.error(
    {
      status: response.status,
      cookieNames: cookiePairs.map((pair) => pair.slice(0, pair.indexOf('='))),
    },
    '[ForumLogin] Authentication failed.',
  );
  throw new Error('Authentication failed.');
}

export function loginToForum(page?: string): Promise<void> {
  if (!loginPromise) {
    loginPromise = performForumLogin(page).finally(() => {
      loginPromise = undefined;
    });
  }

  return loginPromise;
}

export async function getAuthenticatedPage(
  url: string,
  config: AxiosRequestConfig = {},
): Promise<{ $: CheerioAPI; html: string; observedAt: Date }> {
  if (loginPromise) await loginPromise;
  const version = sessionVersion;
  for (let attempt = 0; attempt < 2; attempt++) {
    const start = new Date();
    const { data: html, config: sent } = await api.get<string>(url, config);
    const $ = load(html);
    if ($('#hellomember').length) return { $, html, observedAt: sent?.observedAt ?? start };
    if (attempt === 1) break;

    // A late guest response can arrive after another request has refreshed the session.
    if (loginPromise) await loginPromise;
    else if (version === sessionVersion) await loginToForum(url);
  }
  throw new Error(`Forum session is not authenticated after login for ${url}`);
}
