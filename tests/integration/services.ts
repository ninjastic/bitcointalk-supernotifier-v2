import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const containers: string[] = [];

export function docker(...args: string[]): string {
  return execFileSync('docker', args, { encoding: 'utf8' }).trim();
}

export function service(image: string, port: number, ...options: string[]): string {
  const id = docker('run', '--rm', '-d', '-p', `127.0.0.1::${port}`, ...options, image);
  containers.push(id);
  const address = docker('port', id, String(port));
  assert.match(address, /^127\.0\.0\.1:\d+$/);
  return address.split(':')[1];
}

export function run(...args: string[]) {
  execFileSync('bun', args, { stdio: 'inherit', timeout: 60000 });
}

export async function withTestServices(test: (postgres: string) => Promise<void>) {
  try {
    const password = crypto.randomUUID();
    const pgPort = service('postgres:16', 5432, '-e', `POSTGRES_PASSWORD=${password}`);
    const redisPort = service('redis:alpine', 6379);
    Object.assign(process.env, {
      NODE_ENV: 'test',
      POST_RETENTION: 'legacy',
      POST_CAPTURE_ENABLED: 'false',
      POST_ARCHIVE_TOKEN: '',
      HEARTBEAT_MERITS: '',
      HEARTBEAT_POSTS: '',
      POSTGRES_HOST: '127.0.0.1',
      POSTGRES_PORT: pgPort,
      POSTGRES_USER: 'postgres',
      POSTGRES_PASSWORD: password,
      POSTGRES_DB: 'postgres',
      REDIS_HOST: '127.0.0.1',
      REDIS_PORT: redisPort,
      REDIS_PASSWORD: '',
      ELASTIC_SEARCH_URL: '',
      ELASTIC_SEARCH_USER: '',
      ELASTIC_SEARCH_PASSWORD: '',
    });

    const [postgres, redis] = containers;
    for (let i = 0; i < 60; i++) {
      try {
        docker('exec', postgres, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres');
        assert.equal(docker('exec', redis, 'redis-cli', 'ping'), 'PONG');
        break;
      } catch (error) {
        if (i === 59) throw error;
        await Bun.sleep(500);
      }
    }
    await test(postgres);
  } finally {
    if (containers.length) docker('rm', '-f', ...containers.splice(0));
  }
}
