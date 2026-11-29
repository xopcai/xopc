import type { GatewayApiEnvelope, GatewayErrorObject } from '@xopcai/gateway-contract';
import type { Context, Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { z } from 'zod';

export type HttpMethod = 'get' | 'post' | 'put' | 'patch' | 'delete';

export interface GatewayRouteSpec<
  TBodySchema extends z.ZodType | undefined = undefined,
  TQuerySchema extends z.ZodType | undefined = undefined,
  TResponse = unknown,
> {
  method: HttpMethod;
  path: string;
  bodySchema?: TBodySchema;
  querySchema?: TQuerySchema;
  handler: (ctx: {
    c: Context;
    body: TBodySchema extends z.ZodType ? z.infer<TBodySchema> : undefined;
    query: TQuerySchema extends z.ZodType ? z.infer<TQuerySchema> : undefined;
  }) => Promise<Response | GatewayApiEnvelope<TResponse>> | Response | GatewayApiEnvelope<TResponse>;
}

export function gatewayOk<T>(c: Context, payload: T, status: ContentfulStatusCode = 200): Response {
  return c.json({ ok: true, payload } satisfies GatewayApiEnvelope<T>, status);
}

export function gatewayFail(
  c: Context,
  error: GatewayErrorObject | string,
  status: ContentfulStatusCode = 400,
): Response {
  const normalized: GatewayErrorObject = typeof error === 'string'
    ? { code: 'BAD_REQUEST', message: error }
    : error;
  return c.json({ ok: false, error: normalized } satisfies GatewayApiEnvelope<never>, status);
}

/**
 * Contract-first route helper that validates JSON bodies and query parameters
 * with Zod schemas from `@xopcai/gateway-contract` before invoking the handler.
 */
export function defineGatewayRoute<
  TBodySchema extends z.ZodType | undefined = undefined,
  TQuerySchema extends z.ZodType | undefined = undefined,
  TResponse = unknown,
>(
  app: Hono,
  spec: GatewayRouteSpec<TBodySchema, TQuerySchema, TResponse>,
): void {
  app[spec.method](spec.path, async (c) => {
    let parsedQuery: unknown;
    if (spec.querySchema) {
      const rawQuery = c.req.query();
      const result = spec.querySchema.safeParse(rawQuery);
      if (!result.success) {
        return gatewayFail(
          c,
          {
            code: 'INVALID_QUERY',
            message: result.error.issues.map((issue) => issue.message).join('; '),
            details: result.error.issues,
          },
          400,
        );
      }
      parsedQuery = result.data;
    }

    let parsedBody: unknown;
    if (spec.bodySchema) {
      let rawJson: unknown;
      try {
        rawJson = await c.req.json();
      } catch {
        return gatewayFail(c, { code: 'INVALID_JSON', message: 'Invalid JSON request body' }, 400);
      }
      const result = spec.bodySchema.safeParse(rawJson);
      if (!result.success) {
        return gatewayFail(
          c,
          {
            code: 'INVALID_BODY',
            message: result.error.issues.map((issue) => issue.message).join('; '),
            details: result.error.issues,
          },
          400,
        );
      }
      parsedBody = result.data;
    }

    const outcome = await spec.handler({
      c,
      body: parsedBody as TBodySchema extends z.ZodType ? z.infer<TBodySchema> : undefined,
      query: parsedQuery as TQuerySchema extends z.ZodType ? z.infer<TQuerySchema> : undefined,
    });
    if (outcome instanceof Response) return outcome;
    return c.json(outcome, outcome.ok ? 200 : 400);
  });
}
