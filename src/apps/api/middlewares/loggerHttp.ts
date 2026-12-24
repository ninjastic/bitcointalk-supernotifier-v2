import pinoHttp from 'pino-http';

import logger from '##/platform/logger';

const loggerHttp = pinoHttp({ logger });

export default loggerHttp;
