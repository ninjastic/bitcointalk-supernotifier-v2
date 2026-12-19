import { expect, test } from 'bun:test';

function runSync(...args: string[]) {
  return Bun.spawnSync(['bun', 'src/apps/elastic-sync/main.ts', ...args], {
    env: { ...process.env, ELASTIC_SEARCH_URL: '', POSTGRES_HOST: '127.0.0.1', POSTGRES_PORT: '1' },
    timeout: 5000,
  });
}

test('Elastic Sync parses --help without connecting to services', () => {
  const result = runSync('--help');
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString()).toContain('--bootstrap');
  expect(result.stdout.toString()).toContain('--exitAfter');
});

test('bootstrap-only flags cannot silently start the continuous worker', () => {
  const result = runSync('--exitAfter');
  expect(result.exitCode).toBe(1);
  expect(result.stderr.toString()).toContain('require --bootstrap');
});

test('a fatal Elastic Sync configuration error exits unsuccessfully', () => {
  const result = runSync('--bootstrap', '--exitAfter');
  expect(result.exitCode).toBe(1);
  expect(result.stdout.toString() + result.stderr.toString()).toContain('ELASTIC_SEARCH_URL');
});
