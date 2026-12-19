import { isAxiosError } from 'axios';
import pino from 'pino';
import noir from 'pino-noir';
import { err as pinoErrSerializer } from 'pino-std-serializers';

const redaction = noir(
  [
    'post.content',
    'value.new_content',
    'value.post.content',
    'data.post.content',
    'value.pagePosts.*',
  ],
  'TRIMMED',
);

function serializeError(error: Error) {
  if (!isAxiosError(error)) return pinoErrSerializer(error);

  // Axios serializes the request config, including session cookies, by default.
  const { name, message, stack, code, status, config } = error;
  return { name, message, stack, code, status, method: config?.method, timeout: config?.timeout };
}

const logger = pino({
  level: process.env.NODE_ENV === 'development' ? 'debug' : 'info',
  base: { pid: process.pid },
  timestamp: () => `,"time":"${new Date(Date.now()).toISOString()}"`,
  serializers: {
    error: serializeError,
    err: serializeError,
    ...redaction,
  },
});

function exitWithError(error: unknown): never {
  logger.fatal({ error });
  process.exit(1);
}

process.on('uncaughtException', exitWithError);
process.on('unhandledRejection', exitWithError);

export default logger;
