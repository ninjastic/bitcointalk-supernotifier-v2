import { z } from 'zod';

import { AdminHttpError } from '##/domain/admin/errors';
import { notificationTypeEnum } from '##/platform/db/schema';

export function parseWithSchema<S extends z.ZodTypeAny>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input);
  if (!result.success) {
    const message = result.error.issues
      .map((issue) =>
        issue.path.length ? `${issue.path.join('.')}: ${issue.message}` : issue.message,
      )
      .join('; ');
    throw new AdminHttpError(400, message || 'Invalid request parameters');
  }
  return result.data;
}

export function parseQuery<S extends z.ZodTypeAny>(request: Request, schema: S): z.output<S> {
  return parseWithSchema(schema, Object.fromEntries(new URL(request.url).searchParams));
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    throw new AdminHttpError(400, 'Invalid JSON body');
  }
}

export async function parseJsonBody<S extends z.ZodTypeAny>(
  request: Request,
  schema: S,
): Promise<z.output<S>> {
  return parseWithSchema(schema, await readJsonBody(request));
}

function optionalBlankable<S extends z.ZodTypeAny>(schema: S) {
  return z.preprocess(
    (raw) => (typeof raw === 'string' && !raw.trim() ? undefined : raw),
    schema.optional(),
  );
}

export const positivePgIntSchema = z
  .string()
  .trim()
  .regex(/^\d+$/, 'Must be a positive integer')
  .transform((value) => Number(value))
  .refine((num) => Number.isInteger(num) && num > 0 && num <= 2147483647, 'Integer out of range');

function optionalIntSchema(fallback: number) {
  return z.preprocess((raw) => {
    if (raw === undefined || raw === null || raw === '') return fallback;
    const num = Number(typeof raw === 'string' ? raw.trim() : raw);
    return Number.isFinite(num) ? Math.floor(num) : fallback;
  }, z.number().int());
}

const optionalDateSchema = optionalBlankable(
  z
    .string()
    .refine((value) => !Number.isNaN(new Date(value.trim()).getTime()), 'Invalid date filter')
    .transform((value) => new Date(value.trim())),
);

const optionalBooleanParamSchema = z
  .enum(['true', 'false'])
  .optional()
  .transform((value) => (value === 'true' ? true : value === 'false' ? false : undefined));

const optionalTrimmedStringSchema = z
  .string()
  .optional()
  .transform((value) => {
    const trimmed = value?.trim();
    return trimmed ? trimmed : undefined;
  });

export const queueKeySchema = z.enum(['telegram', 'scraper']);
const queueStateSchema = z.enum(['failed', 'waiting', 'active', 'delayed', 'completed']);
export const cacheKeySchema = z.enum(['apiMeta']);
const notificationTypeSchema = z.enum(notificationTypeEnum.enumValues);
export const telegramIdSchema = z
  .string()
  .trim()
  .regex(/^-?\d+$/, 'Invalid telegramId');

export const loginBodySchema = z.object({
  username: z.string().default(''),
  password: z.string().default(''),
});

export const notificationsQuerySchema = z.object({
  limit: optionalIntSchema(50),
  offset: optionalIntSchema(0),
  type: optionalBlankable(notificationTypeSchema),
  types: optionalBlankable(
    z
      .string()
      .transform((v) => v.split(','))
      .pipe(z.array(notificationTypeSchema).max(notificationTypeEnum.enumValues.length)),
  ),
  telegramId: optionalBlankable(telegramIdSchema),
  postId: optionalBlankable(positivePgIntSchema),
  user: optionalTrimmedStringSchema,
  since: optionalDateSchema,
  until: optionalDateSchema,
});

export const previewQuerySchema = z.object({ meritId: z.string().uuid().optional() });

export const recentPostsQuerySchema = z.object({
  limit: optionalIntSchema(30),
  query: optionalTrimmedStringSchema,
});

export const explainPostQuerySchema = z.object({
  postId: positivePgIntSchema,
  user: z.string().trim().min(1, 'Both valid positive postId and user are required'),
});

export const explainMeritQuerySchema = z
  .object({
    postId: optionalBlankable(positivePgIntSchema),
    meritId: optionalTrimmedStringSchema,
    user: z.string().trim().min(1, 'user is required'),
  })
  .refine((data) => data.postId !== undefined || Boolean(data.meritId), {
    message: 'user and either postId or meritId are required',
  });

export const queueJobsQuerySchema = z.object({
  state: queueStateSchema.default('failed'),
  start: optionalIntSchema(0),
  scan: optionalIntSchema(0),
  limit: optionalIntSchema(50),
  search: optionalTrimmedStringSchema,
});

export const retryJobBodySchema = z.object({
  forceResetSending: z.boolean().optional().default(false),
});

export const retryFailedBodySchema = z.object({
  limit: optionalIntSchema(100),
});

export const cleanQueueBodySchema = z.object({
  status: z.enum(['completed', 'failed']),
  graceMs: optionalIntSchema(3_600_000),
  limit: optionalIntSchema(1000),
});

export const usersQuerySchema = z.object({
  query: optionalTrimmedStringSchema,
  blocked: optionalBooleanParamSchema,
  isGroup: optionalBooleanParamSchema,
  limit: optionalIntSchema(50),
  offset: optionalIntSchema(0),
});

export const outboxQuerySchema = z.object({
  offset: optionalIntSchema(0),
  limit: optionalIntSchema(100),
});

export const logsQuerySchema = z.object({
  services: optionalTrimmedStringSchema,
  limit: optionalIntSchema(200),
  minLevel: optionalTrimmedStringSchema,
  query: optionalTrimmedStringSchema,
});
