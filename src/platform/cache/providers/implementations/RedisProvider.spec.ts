import RedisProvider from './RedisProvider';

const mockClient = {
  scan: jest.fn(),
  keys: jest.fn(),
  pipeline: jest.fn(),
};

jest.mock('ioredis', () => jest.fn().mockImplementation(() => mockClient));

function makePipeline(execResult: unknown[] = []) {
  const pipeline = {
    get: jest.fn().mockReturnThis(),
    del: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue(execResult),
  };
  return pipeline;
}

describe('RedisProvider prefix operations', () => {
  let provider: RedisProvider;

  beforeEach(() => {
    jest.clearAllMocks();
    provider = new RedisProvider();
  });

  test('recoverByPrefix uses SCAN across cursors, dedupes keys and parses values', async () => {
    mockClient.scan
      .mockResolvedValueOnce(['5', ['a', 'b']])
      .mockResolvedValueOnce(['0', ['b', 'c']]);

    const pipeline = makePipeline([
      [null, JSON.stringify({ n: 1 })],
      [new Error('boom'), null],
      [null, null],
    ]);
    mockClient.pipeline.mockReturnValue(pipeline);

    const result = await provider.recoverByPrefix<{ n: number }>('prefix:*');

    expect(mockClient.keys).not.toHaveBeenCalled();
    expect(mockClient.scan).toHaveBeenNthCalledWith(1, '0', 'MATCH', 'prefix:*', 'COUNT', 200);
    expect(mockClient.scan).toHaveBeenNthCalledWith(2, '5', 'MATCH', 'prefix:*', 'COUNT', 200);
    expect(pipeline.get).toHaveBeenCalledTimes(3);
    expect(result).toEqual([{ n: 1 }]);
  });

  test('recoverByPrefix returns [] without a pipeline when nothing matches', async () => {
    mockClient.scan.mockResolvedValueOnce(['0', []]);

    expect(await provider.recoverByPrefix('none:*')).toEqual([]);
    expect(mockClient.pipeline).not.toHaveBeenCalled();
  });

  test('invalidateByPrefix skips the pipeline when nothing matches', async () => {
    mockClient.scan.mockResolvedValueOnce(['0', []]);

    await provider.invalidateByPrefix('none:*');

    expect(mockClient.keys).not.toHaveBeenCalled();
    expect(mockClient.pipeline).not.toHaveBeenCalled();
  });

  test('invalidateByPrefix deletes keys in chunks of 500', async () => {
    const keys = Array.from({ length: 1100 }, (_, i) => `k${i}`);
    mockClient.scan.mockResolvedValueOnce(['0', keys]);

    const pipelines = [makePipeline(), makePipeline(), makePipeline()];
    pipelines.forEach((p) => mockClient.pipeline.mockReturnValueOnce(p));

    await provider.invalidateByPrefix('k*');

    expect(mockClient.pipeline).toHaveBeenCalledTimes(3);
    expect(pipelines.map((p) => p.del.mock.calls.length)).toEqual([500, 500, 100]);
    pipelines.forEach((p) => expect(p.exec).toHaveBeenCalledTimes(1));
  });
});
