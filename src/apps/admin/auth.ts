import crypto from 'node:crypto';

export const ADMIN_SESSION_COOKIE = 'supernotifier_admin_session';
const SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

export interface AdminSecurityConfig {
  host: string;
  port: number;
  username: string;
  password: string;
  allowUnauthenticated: boolean;
}

export function loadAdminSecurityConfig(
  env: Record<string, string | undefined> = process.env,
): AdminSecurityConfig {
  const parsedPort = Number(env.ADMIN_PORT || 3334);
  return {
    host: (env.ADMIN_HOST || '127.0.0.1').trim(),
    port: Number.isInteger(parsedPort) && parsedPort > 0 ? parsedPort : 3334,
    username: env.ADMIN_USER || 'admin',
    password: env.ADMIN_PASSWORD || '',
    allowUnauthenticated: env.ADMIN_ALLOW_UNAUTHENTICATED === 'true',
  };
}

function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return normalized === '127.0.0.1' || normalized === '::1' || normalized === 'localhost';
}

export function validateAdminSecurityConfig(config: AdminSecurityConfig): void {
  if (!config.password && !isLoopbackHost(config.host) && !config.allowUnauthenticated) {
    throw new Error(
      `Refusing to bind admin panel to non-loopback host "${config.host}" without ADMIN_PASSWORD. Set ADMIN_PASSWORD (recommended) or ADMIN_ALLOW_UNAUTHENTICATED=true if protected externally.`,
    );
  }
}

function timingSafeEqualString(a: string, b: string): boolean {
  const digestA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const digestB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

function computeSessionToken(config: AdminSecurityConfig): string {
  return crypto.createHmac('sha256', config.password).update(config.username, 'utf8').digest('hex');
}

function parseBasicAuth(header: string | null): { username: string; password: string } | null {
  if (!header) return null;
  const match = /^Basic\s+(.+)$/i.exec(header.trim());
  if (!match) return null;
  let decoded: string;
  try {
    decoded = Buffer.from(match[1], 'base64').toString('utf8');
  } catch {
    return null;
  }
  const sep = decoded.indexOf(':');
  if (sep === -1) return null;
  return {
    username: decoded.slice(0, sep),
    password: decoded.slice(sep + 1),
  };
}

function parseCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    if (trimmed.slice(0, eq) === name) {
      return trimmed.slice(eq + 1);
    }
  }
  return null;
}

export function verifyAdminCredentials(
  username: string,
  password: string,
  config: AdminSecurityConfig,
): boolean {
  if (!config.password) return true;
  return (
    timingSafeEqualString(username, config.username) &&
    timingSafeEqualString(password, config.password)
  );
}

export function buildSessionCookie(config: AdminSecurityConfig, request: Request): string {
  const token = computeSessionToken(config);
  const forwardedProto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
  const isHttps = forwardedProto === 'https' || new URL(request.url).protocol === 'https:';
  const secureFlag = isHttps ? '; Secure' : '';
  return `${ADMIN_SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}${secureFlag}`;
}

export function applySecurityHeaders(response: Response): Response {
  response.headers.set('Cache-Control', 'no-store');
  response.headers.set('X-Robots-Tag', 'noindex, nofollow');
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('X-Frame-Options', 'DENY');
  response.headers.set('Referrer-Policy', 'no-referrer');
  return response;
}

export function checkAdminAuth(request: Request, config: AdminSecurityConfig): Response | null {
  if (!config.password) {
    return null;
  }

  const tokenHeader = request.headers.get('x-admin-token');
  if (tokenHeader && timingSafeEqualString(tokenHeader, config.password)) {
    return null;
  }

  const basic = parseBasicAuth(request.headers.get('authorization'));
  if (basic && verifyAdminCredentials(basic.username, basic.password, config)) {
    return null;
  }

  const sessionCookie = parseCookieValue(request.headers.get('cookie'), ADMIN_SESSION_COOKIE);
  if (sessionCookie && timingSafeEqualString(sessionCookie, computeSessionToken(config))) {
    return null;
  }

  return applySecurityHeaders(
    Response.json(
      { error: true, message: 'Authentication required' },
      {
        status: 401,
        headers: { 'WWW-Authenticate': 'Basic realm="SuperNotifier Admin"' },
      },
    ),
  );
}
