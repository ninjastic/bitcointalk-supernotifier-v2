import 'reflect-metadata';

import GetNextPostChangeCheckService from './GetNextPostChangeCheckService';

describe('GetNextPostChangeCheckService', () => {
  test('resolves to undefined without needing any cache provider', async () => {
    const service = new GetNextPostChangeCheckService();

    await expect(service.execute({ post_id: 123 })).resolves.toBeUndefined();
    await expect(service.execute({ post_id: Number.NaN })).resolves.toBeUndefined();
  });
});
