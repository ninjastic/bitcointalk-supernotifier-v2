import pinoHttp from 'pino-http';

import logger from '##/platform/logger';

const loggerHttp = pinoHttp({
  logger,
  redact: ['req.headers.authorization', 'req.headers["x-archive-account"]'],
});

export default loggerHttp;
