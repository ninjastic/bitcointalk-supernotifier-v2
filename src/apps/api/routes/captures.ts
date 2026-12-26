import { Router } from 'express';
import { archiveLimiter, validArchiveToken } from '../middlewares/rateLimiter';
import { z } from 'zod';
import { captureEnabled, requestArchive, timeline } from '##/domain/posts/captures';
import { retentionSync } from '##/domain/posts/retention';
import { asyncHandler } from '../middlewares/asyncHandler';

const router = Router();
const accountKey = z.string().regex(/^[a-f0-9]{64}$/);
const postId = z.coerce.number().int().positive().max(2147483647);

const authorize: import('express').RequestHandler = (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  const secret = process.env.POST_ARCHIVE_TOKEN;
  if (!secret || !retentionSync()) return res.sendStatus(404);
  if (!validArchiveToken(req)) return res.sendStatus(401);
  next();
};
router.get(
  '/:postId/timeline',
  authorize,
  archiveLimiter,
  asyncHandler(async (req, res) => {
    const parsed = z
      .object({ postId, request: z.string().uuid().optional(), account: accountKey.optional() })
      .safeParse({
        postId: req.params.postId,
        request: req.query.request,
        account: req.get('x-archive-account'),
      });
    if (!parsed.success || (parsed.data.request && !parsed.data.account))
      return res.sendStatus(400);
    const result = await timeline(parsed.data.postId, parsed.data.request, parsed.data.account);
    if (!result) return res.sendStatus(404);
    return res.json(result);
  }),
);
router.post(
  '/:postId/captures',
  authorize,
  archiveLimiter,
  asyncHandler(async (req, res) => {
    if (!captureEnabled()) return res.sendStatus(404);
    const parsed = z
      .object({ postId, account: accountKey, body: z.object({ id: z.string().uuid() }).strict() })
      .safeParse({
        postId: req.params.postId,
        account: req.get('x-archive-account'),
        body: req.body,
      });
    if (!parsed.success) return res.sendStatus(400);
    const { postId: id, body, account } = parsed.data;
    const status = await requestArchive(body.id, id, account);
    if (status >= 400) return res.sendStatus(status);
    return res.status(status).json((await timeline(id, body.id, account))?.request);
  }),
);
export default router;
