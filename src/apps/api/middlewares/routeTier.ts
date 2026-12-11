import type { Request } from 'express';

export function parsePositiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);

  if (value !== undefined && value.trim() !== '' && Number.isFinite(parsed) && parsed > 0) {
    return Math.floor(parsed);
  }

  return fallback;
}

export function parseNonNegativeInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);

  if (value !== undefined && value.trim() !== '' && Number.isFinite(parsed) && parsed >= 0) {
    return Math.floor(parsed);
  }

  return fallback;
}

export function parseTrustProxy(value: string | undefined): boolean | number | string {
  if (value === undefined || value.trim() === '') {
    return 1;
  }

  const trimmed = value.trim();
  const lowered = trimmed.toLowerCase();

  if (lowered === 'false' || lowered === '0') {
    return false;
  }

  if (lowered === 'true') {
    return true;
  }

  if (/^\d+$/.test(trimmed)) {
    return Number(trimmed);
  }

  return trimmed;
}

function normalizePath(rawPath: string): string {
  return rawPath.replace(/\/+$/, '') || '/';
}

function matchesPrefix(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

export function isNotificationRoute(req: Pick<Request, 'path'>): boolean {
  return matchesPrefix(normalizePath(req.path), '/notification');
}

export function isHeavyPublicRoute(req: Pick<Request, 'path'>): boolean {
  const path = normalizePath(req.path);

  if (isNotificationRoute(req)) {
    return false;
  }

  // Single primary-key lookup, no Redis/ES work.
  if (/^\/posts\/\d+\/history$/.test(path)) {
    return false;
  }

  if (
    matchesPrefix(path, '/posts') ||
    matchesPrefix(path, '/addresses') ||
    matchesPrefix(path, '/merits') ||
    matchesPrefix(path, '/bpip') ||
    matchesPrefix(path, '/meta') ||
    matchesPrefix(path, '/boards/top') ||
    matchesPrefix(path, '/boards/total')
  ) {
    return true;
  }

  // User sub-aggregations (/users/:username/boards, /users/id/:id/posts, ...).
  // Plain /users/:username and /users/id/:id stay light.
  if (/^\/users\/id\/[^/]+\/.+/.test(path) || /^\/users\/(?!id\/)[^/]+\/.+/.test(path)) {
    return true;
  }

  return false;
}
