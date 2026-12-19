import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';

import api from './http';
import { getAuthenticatedPage, loginToForum } from './login';

const memberPage = '<div id="hellomember">Welcome</div>';
const guestPage = '<form id="frmLogin"></form>';

function makeAuthResponse(sessionId: string): Response {
  const headers = new Headers();
  headers.append('set-cookie', 'SMFCookie129=auth123; path=/; HttpOnly');
  headers.append('set-cookie', `sessionid=${sessionId}; path=/; HttpOnly`);
  return new Response(null, { status: 302, headers });
}

describe('forum authentication', () => {
  let originalCookie: unknown;
  let originalUser: string | undefined;
  let originalPassword: string | undefined;
  let originalBypassCode: string | undefined;

  beforeEach(() => {
    originalCookie = api.defaults.headers.Cookie;
    originalUser = process.env.BITCOINTALK_USER;
    originalPassword = process.env.BITCOINTALK_PASSWORD;
    originalBypassCode = process.env.BITCOINTALK_BYPASS_CAPTCHA_CODE;

    process.env.BITCOINTALK_USER = 'test-user';
    process.env.BITCOINTALK_PASSWORD = 'test-password';
    process.env.BITCOINTALK_BYPASS_CAPTCHA_CODE = 'test-code';
    api.defaults.headers.Cookie = 'existing=cookie';
  });

  afterEach(() => {
    jest.restoreAllMocks();
    api.defaults.headers.Cookie = originalCookie as string;

    if (originalUser === undefined) delete process.env.BITCOINTALK_USER;
    else process.env.BITCOINTALK_USER = originalUser;

    if (originalPassword === undefined) delete process.env.BITCOINTALK_PASSWORD;
    else process.env.BITCOINTALK_PASSWORD = originalPassword;

    if (originalBypassCode === undefined) delete process.env.BITCOINTALK_BYPASS_CAPTCHA_CODE;
    else process.env.BITCOINTALK_BYPASS_CAPTCHA_CODE = originalBypassCode;
  });

  test('posts FormData via global fetch and stores clean cookie pairs on auth success', async () => {
    const headers = new Headers();
    headers.append('set-cookie', 'SMFCookie129=auth123; path=/; HttpOnly');
    headers.append('set-cookie', 'sessionid=sess456; path=/; HttpOnly');

    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 302, headers }));

    await loginToForum();

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('https://bitcointalk.org/index.php?action=login2;ccode=test-code');
    expect(init?.method).toBe('POST');
    expect(init?.redirect).toBe('manual');
    expect(init?.body).toBeInstanceOf(FormData);

    const body = init?.body as FormData;
    expect(body.get('user')).toBe('test-user');
    expect(body.get('passwrd')).toBe('test-password');
    expect(body.get('cookieneverexp')).toBe('on');
    expect(body.get('hash_passwrd')).toBe('');
    expect(body.get('totp_value')).toBe('');

    expect(api.defaults.headers.Cookie).toBe('SMFCookie129=auth123; sessionid=sess456');
  });

  test('rejects and preserves existing Cookie header when response lacks auth cookie', async () => {
    const headers = new Headers();
    headers.append('set-cookie', 'sessionid=onlysession; path=/; HttpOnly');

    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('You should fill in a username.', { status: 200, headers }));

    await expect(loginToForum()).rejects.toThrow('Authentication failed.');
    expect(api.defaults.headers.Cookie).toBe('existing=cookie');
  });

  test('rejects redirects with multiple cookies but no usable auth cookie', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    for (const cookie of ['other=value', 'SMFCookie129=deleted', 'SMFCookie129=']) {
      const headers = new Headers();
      headers.append('set-cookie', 'sessionid=guest; path=/');
      headers.append('set-cookie', cookie + '; path=/');
      fetchSpy.mockResolvedValueOnce(new Response(null, { status: 302, headers }));
      await expect(loginToForum()).rejects.toThrow('Authentication failed.');
      expect(api.defaults.headers.Cookie).toBe('existing=cookie');
    }
  });

  test('deduplicates concurrent calls and allows a fresh login after settlement', async () => {
    let resolveFirst!: (value: Response) => void;
    const firstResponsePromise = new Promise<Response>((resolve) => {
      resolveFirst = resolve;
    });

    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockReturnValueOnce(firstResponsePromise)
      .mockResolvedValueOnce(makeAuthResponse('second'));

    const call1 = loginToForum();
    const call2 = loginToForum();
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    resolveFirst(makeAuthResponse('first'));
    await Promise.all([call1, call2]);
    expect(api.defaults.headers.Cookie).toBe('SMFCookie129=auth123; sessionid=first');

    await loginToForum();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(api.defaults.headers.Cookie).toBe('SMFCookie129=auth123; sessionid=second');
  });

  test('page requests wait for startup login and use the authenticated response directly', async () => {
    const login = Promise.withResolvers<Response>();
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockReturnValue(login.promise);
    const get = jest.spyOn(api, 'get').mockResolvedValue({ data: memberPage } as never);

    const startup = loginToForum();
    const page = getAuthenticatedPage('index.php?action=recent');
    expect(get).not.toHaveBeenCalled();
    login.resolve(makeAuthResponse('startup'));
    await startup;
    const { $, html } = await page;
    expect($('#hellomember').text()).toBe('Welcome');
    expect(html).toBe(memberPage);
    expect(get).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  test('a guest response arriving after another page refreshed retries without logging in again', async () => {
    const late = Promise.withResolvers<{ data: string }>();
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(makeAuthResponse('new'));
    const get = jest
      .spyOn(api, 'get')
      .mockReturnValueOnce(late.promise as never)
      .mockResolvedValueOnce({ data: guestPage } as never)
      .mockResolvedValue({ data: memberPage } as never);

    const merits = getAuthenticatedPage('index.php?action=merit;stats=recent');
    await getAuthenticatedPage('index.php?action=recent');
    late.resolve({ data: guestPage });
    expect((await merits).html).toBe(memberPage);
    expect(get).toHaveBeenCalledTimes(4);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  test('retries once with the same request options and rejects a persistent guest page', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(makeAuthResponse('new'));
    const get = jest.spyOn(api, 'get').mockResolvedValue({ data: guestPage } as never);
    const url = 'index.php?topic=123';
    const config = { validateStatus: (status: number) => status === 404 };

    await expect(getAuthenticatedPage(url, config)).rejects.toThrow(/not authenticated/);
    expect(get.mock.calls).toEqual([
      [url, config],
      [url, config],
    ]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  test('queued requests send the refreshed cookie even if enqueued before login', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(makeAuthResponse('new'));
    const cookies: string[] = [];
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(request) {
        const cookie = request.headers.get('cookie');
        cookies.push(cookie);
        return new Response(cookie === 'existing=cookie' ? guestPage : memberPage);
      },
    });
    try {
      const config = { baseURL: server.url.href, proxy: false as const };
      await Promise.all([
        getAuthenticatedPage('index.php?action=recent', config),
        getAuthenticatedPage('index.php?action=merit;stats=recent', config),
      ]);
      const fresh = 'SMFCookie129=auth123; sessionid=new';
      expect(cookies).toEqual(['existing=cookie', fresh, fresh]);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      await server.stop(true);
    }
  });
});
