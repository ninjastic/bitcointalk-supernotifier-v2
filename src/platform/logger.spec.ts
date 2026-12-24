import { expect, test } from 'bun:test';
import { AxiosError, AxiosHeaders } from 'axios';
import { symbols } from 'pino';

import logger, { resolveLogLevel } from './logger';

test('resolveLogLevel honors valid LOG_LEVEL overrides and falls back by NODE_ENV', () => {
  expect(resolveLogLevel({ LOG_LEVEL: 'debug', NODE_ENV: 'production' })).toBe('debug');
  expect(resolveLogLevel({ LOG_LEVEL: '  WARN ', NODE_ENV: 'production' })).toBe('warn');
  expect(resolveLogLevel({ LOG_LEVEL: 'silent', NODE_ENV: 'development' })).toBe('silent');
  expect(resolveLogLevel({ LOG_LEVEL: 'verbose', NODE_ENV: 'production' })).toBe('info');
  expect(resolveLogLevel({ LOG_LEVEL: 'invalid', NODE_ENV: 'development' })).toBe('debug');
  expect(resolveLogLevel({ NODE_ENV: 'development' })).toBe('debug');
  expect(resolveLogLevel({ NODE_ENV: 'production' })).toBe('info');
  expect(resolveLogLevel({})).toBe('info');
});

test('Axios failures retain timeout diagnostics without logging request secrets', () => {
  const error = new AxiosError('timeout of 10000ms exceeded', 'ECONNABORTED', {
    headers: new AxiosHeaders({ Cookie: 'sessionid=secret' }),
    data: 'secret-body',
    url: '/login?token=secret',
    method: 'get',
    timeout: 10000,
  });

  for (const key of ['error', 'err']) {
    const serialized = logger[symbols.serializersSym][key](error);
    expect(serialized).toMatchObject({ code: 'ECONNABORTED', timeout: 10000, method: 'get' });
    expect(JSON.stringify(serialized)).not.toContain('secret');
  }
});
