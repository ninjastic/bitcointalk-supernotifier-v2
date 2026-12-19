import { describe, expect, test } from 'bun:test';

import { load } from 'cheerio';
import { isValid, sub } from 'date-fns';

import { extractForumDate } from '##/platform/forum/utils';

import { parsePostHtml } from './parse-post-html';

const DATE_TEXT = 'December 19, 2026, 05:25:33 PM';

const loggedInHtml = `
  <html>
    <body>
      <div class="tborder">
        <table><tbody><tr><td>Header</td></tr></tbody></table>
        <table>
          <tbody>
            <tr>
              <td class="titlebg2"><span>Hello User</span></td>
              <td class="titlebg2"><span>${DATE_TEXT}</span></td>
            </tr>
          </tbody>
        </table>
      </div>
      <div id="bodyarea"></div>
      <form id="quickModForm"><table class="bordercolor"><tbody></tbody></table></form>
    </body>
  </html>
`;

const guestHtml = `
  <html>
    <body>
      <div class="tborder">
        <table><tbody><tr><td>Header</td></tr></tbody></table>
        <table>
          <tbody>
            <tr>
              <td class="titlebg2"><span class="smalltext">${DATE_TEXT}</span></td>
            </tr>
          </tbody>
        </table>
      </div>
      <div id="bodyarea"></div>
      <form id="quickModForm"><table class="bordercolor"><tbody></tbody></table></form>
    </body>
  </html>
`;

const missingDateHtml = `
  <html>
    <body>
      <div class="tborder"></div>
      <div id="bodyarea"></div>
      <form id="quickModForm"><table class="bordercolor"><tbody></tbody></table></form>
    </body>
  </html>
`;

describe('extractForumDate', () => {
  const expectedDate = sub(new Date(DATE_TEXT), { minutes: new Date().getTimezoneOffset() });

  test('extracts date from logged-in header layout', () => {
    const result = extractForumDate(load(loggedInHtml));
    expect(result).toBeDefined();
    expect(isValid(result)).toBe(true);
    expect(result?.toISOString()).toBe(expectedDate.toISOString());
  });

  test('extracts date from guest header layout', () => {
    const result = extractForumDate(load(guestHtml));
    expect(result).toBeDefined();
    expect(isValid(result)).toBe(true);
    expect(result?.toISOString()).toBe(expectedDate.toISOString());
  });

  test('returns undefined when date header is missing', () => {
    expect(extractForumDate(load(missingDateHtml))).toBeUndefined();
  });
});

describe('parsePostHtml', () => {
  const expectedDate = sub(new Date(DATE_TEXT), { minutes: new Date().getTimezoneOffset() });

  test('returns valid scrapedForumDate when header date is present', () => {
    const parsed = parsePostHtml(loggedInHtml, 123);
    expect(parsed.success).toBe(true);
    expect(parsed.scrapedForumDate).toBeDefined();
    expect(isValid(parsed.scrapedForumDate)).toBe(true);
    expect(parsed.scrapedForumDate?.toISOString()).toBe(expectedDate.toISOString());
  });

  test('returns undefined scrapedForumDate when header date is missing', () => {
    const parsed = parsePostHtml(missingDateHtml, 123);
    expect(parsed.success).toBe(true);
    expect(parsed.scrapedForumDate).toBeUndefined();
  });
});
