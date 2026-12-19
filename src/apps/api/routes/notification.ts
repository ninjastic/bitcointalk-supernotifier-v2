import type { NextFunction, Request, Response } from 'express';

import { Router } from 'express';
import Joi from 'joi';

import { findNotificationApiKey } from '##/domain/users/api-keys';
import { addTelegramJob } from '##/platform/queues/telegram';

const notificationRouter = Router();

notificationRouter.post('/', (request: Request, response: Response, next: NextFunction) => {
  void (async () => {
    const validationSchema = Joi.object().keys({
      api_key: Joi.string().required(),
      message: Joi.string().required(),
    });

    const { error, value: body } = validationSchema.validate(request.body);

    if (error) {
      return response
        .status(400)
        .json({ error: true, message: error.details.map((detail) => detail.message).join(', ') });
    }

    const notificationApiKey = await findNotificationApiKey({ api_key: body.api_key });

    if (!notificationApiKey) {
      return response.status(404).json({ error: true, message: 'api_key is invalid' });
    }

    await addTelegramJob('sendApiNotification', {
      telegram_id: notificationApiKey.telegram_id,
      message: body.message,
    });

    return response.json({ error: false, message: 'Notification dispatched' });
  })().catch(next);
});

export default notificationRouter;
