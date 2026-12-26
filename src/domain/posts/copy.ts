import { createHash } from 'node:crypto';
import { load } from 'cheerio';

export function extractImageUrl(url: string): string {
  try {
    const urlObj = new URL(url);
    const imageUrl = urlObj.searchParams.get('u');
    return imageUrl || url;
  } catch {
    return url;
  }
}

function resolveQuoteDates($: ReturnType<typeof load>, date: Date) {
  $('.quoteheader').each((_, quoteHeader) => {
    const html = $(quoteHeader).html() ?? '';
    if (html.match(/<b>Today<\/b>/)) {
      const fixedHtml = html.replace(
        /<b>Today<\/b> at/,
        date.toLocaleDateString('en-US', {
          timeZone: 'UTC',
          month: 'long',
          day: '2-digit',
          year: 'numeric',
        }) + ',',
      );
      $(quoteHeader).html(fixedHtml);
    }
  });
}

// A sparse title edit can carry HTML from a different day. Resolve its
// relative dates before treating the inherited body as a new observation.
export function carryBody(content: string, from: Date, to: Date) {
  if (
    !content.includes('<b>Today</b>') ||
    from.toISOString().slice(0, 10) === to.toISOString().slice(0, 10)
  )
    return content;
  const $ = load(content);
  resolveQuoteDates($, from);
  return $('body').html() ?? '';
}

export function normalizePostContent(content: string, date: Date): string {
  const $ = load(content);
  resolveQuoteDates($, date);
  $('img.userimg').each((_, el) => {
    const src = $(el).attr('src');
    if (src && src.startsWith('https://ip.bitcointalk.org/')) {
      $(el).attr('src', extractImageUrl(src));
    }
  });

  return $('body').html() ?? '';
}

export type Copy = { title: string; content: string };
export function fingerprint(copy: Copy, at: Date) {
  return createHash('sha256')
    .update(JSON.stringify([copy.title, normalizePostContent(copy.content, at)]))
    .digest('hex');
}
export function overrides(original: Copy, live: Copy, originalAt: Date, at: Date) {
  const sameBody =
    (original.content === live.content && !live.content.includes('<b>Today</b>')) ||
    normalizePostContent(original.content, originalAt) === normalizePostContent(live.content, at);
  return {
    title: original.title === live.title ? null : live.title,
    content: sameBody ? null : live.content,
  };
}
