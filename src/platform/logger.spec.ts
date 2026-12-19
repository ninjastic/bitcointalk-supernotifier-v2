import { expect, test } from 'bun:test';
import { AxiosError, AxiosHeaders } from 'axios';
import { symbols } from 'pino';

import logger from './logger';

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
