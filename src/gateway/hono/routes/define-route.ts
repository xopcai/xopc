import type { GatewayApiEnvelope, GatewayErrorObject } from '@xopcai/gateway-contract';
import type { Context, Env, Hono, MiddlewareHandler } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { z } from 'zod';

export type HttpMethod = 'get' | 'post' | 'put' | 'patch' | 'delete';

export type GatewayRouteErrorFormat =
  | 'envelope'
  | 'legacy-error-string'
  | 'legacy-ok-error-string'
  | 'legacy-error-object';

export type GatewayRouteBodyParseMode =
  | 'required'
  | 'optional-json'
  | 'lenient-json';

export type GatewayRouteValidationFailure =
  | { kind: 'invalid_json'; message: string }
  | { kind: 'invalid_query'; message: string; error: z.ZodError }
  | { kind: 'invalid_body'; message: string; error: z.ZodError };

export interface DefinedGatewayRouteMetadata {
  method: HttpMethod;
  path: string;
  samplePath: string;
  bundleId?: string | null;
  hasBodySchema: boolean;
  hasQuerySchema: boolean;
}

type InferOptionalZod<TSchema extends z.ZodType | undefined> =
  [TSchema] extends [z.ZodType]
    ? z.ZodType extends TSchema
      ? undefined
      : z.infer<TSchema>
    : undefined;

export interface GatewayRouteSpec<
  TPath extends string = string,
  TBodySchema extends z.ZodType | undefined = undefined,
  TQuerySchema extends z.ZodType | undefined = undefined,
  TResponse = unknown,
> {
  method: HttpMethod;
  path: TPath;
  /**
   * Owning lazy route bundle id, or `null` when eagerly registered on the core authenticated router.
   */
  bundleId?: string | null;
  /**
   * Optional concrete path override for lazy-bundle verification when route params have format constraints.
   */
  samplePath?: string;
  middleware?: MiddlewareHandler | readonly (MiddlewareHandler | undefined)[];
  beforeValidate?: (c: Context<Env, TPath>) => Promise<Response | void> | Response | void;
  bodySchema?: TBodySchema;
  bodyParseMode?: GatewayRouteBodyParseMode;
  querySchema?: TQuerySchema;
  errorFormat?: GatewayRouteErrorFormat;
  onInvalidRequest?: (
    c: Context<Env, TPath>,
    failure: GatewayRouteValidationFailure,
  ) => Response | Promise<Response>;
  handler: (ctx: {
    c: Context<Env, TPath>;
    body: InferOptionalZod<TBodySchema>;
    query: InferOptionalZod<TQuerySchema>;
  }) => Promise<Response | GatewayApiEnvelope<TResponse>> | Response | GatewayApiEnvelope<TResponse>;
}

const definedRoutesByApp = new WeakMap<Hono, DefinedGatewayRouteMetadata[]>();
const globalDefinedRoutes = new Map<string, DefinedGatewayRouteMetadata>();

export function materializeGatewayRoutePath(
  routePath: string,
  explicitSamplePath?: string,
): string {
  if (explicitSamplePath) return explicitSamplePath;
  return routePath.replace(
    /:([A-Za-z0-9_]+)(?:\{[^}]+\})?/g,
    (_match, paramName: string) => `sample-${paramName}`,
  );
}

export function recordDefinedGatewayRoute(
  app: Hono,
  metadata: DefinedGatewayRouteMetadata,
): void {
  const perApp = definedRoutesByApp.get(app);
  if (perApp) {
    perApp.push(metadata);
  } else {
    definedRoutesByApp.set(app, [metadata]);
  }
  globalDefinedRoutes.set(`${metadata.method.toUpperCase()} ${metadata.path}`, metadata);
}

export function getDefinedGatewayRoutes(app?: Hono): readonly DefinedGatewayRouteMetadata[] {
  if (app) {
    return definedRoutesByApp.get(app) ?? [];
  }
  return [...globalDefinedRoutes.values()];
}

export function clearDefinedGatewayRoutesForTests(): void {
  globalDefinedRoutes.clear();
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

function formatValidationFailureResponse(
  c: Context,
  format: GatewayRouteErrorFormat,
  failure: GatewayRouteValidationFailure,
): Response {
  if (format === 'legacy-error-string') {
    return c.json({ error: failure.message }, 400);
  }
  if (format === 'legacy-ok-error-string') {
    return c.json({ ok: false, error: failure.message }, 400);
  }
  if (format === 'legacy-error-object') {
    return c.json({ ok: false, error: { message: failure.message } }, 400);
  }
  if (failure.kind === 'invalid_json') {
    return gatewayFail(c, { code: 'INVALID_JSON', message: failure.message }, 400);
  }
  return gatewayFail(
    c,
    {
      code: failure.kind === 'invalid_query' ? 'INVALID_QUERY' : 'INVALID_BODY',
      message: failure.message,
      details: failure.error.issues,
    },
    400,
  );
}

function buildZodFailureMessage(
  error: z.ZodError,
  format: GatewayRouteErrorFormat,
): string {
  if (format === 'envelope') {
    return error.issues.map((issue) => issue.message).join('; ');
  }
  return error.issues[0]?.message ?? 'Invalid request';
}

async function parseRawBodyForMode(
  c: Context,
  mode: GatewayRouteBodyParseMode,
  format: GatewayRouteErrorFormat,
): Promise<{ ok: true; value: unknown } | { ok: false; failure: GatewayRouteValidationFailure }> {
  const invalidJsonMessage = format === 'envelope' ? 'Invalid JSON request body' : 'Invalid JSON';
  if (mode === 'lenient-json') {
    try {
      return { ok: true, value: await c.req.json() };
    } catch {
      return { ok: true, value: {} };
    }
  }
  if (mode === 'optional-json') {
    const rawText = await c.req.text();
    if (!rawText.trim()) {
      return { ok: true, value: {} };
    }
    try {
      return { ok: true, value: JSON.parse(rawText) };
    } catch {
      return { ok: false, failure: { kind: 'invalid_json', message: invalidJsonMessage } };
    }
  }
  try {
    return { ok: true, value: await c.req.json() };
  } catch {
    return { ok: false, failure: { kind: 'invalid_json', message: invalidJsonMessage } };
  }
}

/**
 * Contract-first route helper that validates JSON bodies and query parameters
 * with Zod schemas from `@xopcai/gateway-contract` before invoking the handler.
 */
export function defineGatewayRoute<
  TPath extends string = string,
  TBodySchema extends z.ZodType | undefined = undefined,
  TQuerySchema extends z.ZodType | undefined = undefined,
  TResponse = unknown,
>(
  app: Hono,
  spec: GatewayRouteSpec<TPath, TBodySchema, TQuerySchema, TResponse>,
): void {
  const errorFormat: GatewayRouteErrorFormat = spec.errorFormat ?? 'envelope';
  const bodyParseMode: GatewayRouteBodyParseMode = spec.bodyParseMode ?? 'required';

  recordDefinedGatewayRoute(app, {
    method: spec.method,
    path: spec.path,
    samplePath: materializeGatewayRoutePath(spec.path, spec.samplePath),
    bundleId: spec.bundleId,
    hasBodySchema: spec.bodySchema !== undefined,
    hasQuerySchema: spec.querySchema !== undefined,
  });

  const respondInvalid = async (
    c: Context<Env, TPath>,
    failure: GatewayRouteValidationFailure,
  ): Promise<Response> => {
    if (spec.onInvalidRequest) {
      return spec.onInvalidRequest(c, failure);
    }
    return formatValidationFailureResponse(c, errorFormat, failure);
  };

  const routeHandler = async (c: Context): Promise<Response> => {
    const typedContext = c as Context<Env, TPath>;
    if (spec.beforeValidate) {
      const earlyResponse = await spec.beforeValidate(typedContext);
      if (earlyResponse instanceof Response) {
        return earlyResponse;
      }
    }

    let parsedQuery: unknown;
    if (spec.querySchema) {
      const rawQuery = c.req.query();
      const result = spec.querySchema.safeParse(rawQuery);
      if (!result.success) {
        return respondInvalid(typedContext, {
          kind: 'invalid_query',
          message: buildZodFailureMessage(result.error, errorFormat),
          error: result.error,
        });
      }
      parsedQuery = result.data;
    }

    let parsedBody: unknown;
    if (spec.bodySchema) {
      const rawBodyResult = await parseRawBodyForMode(c, bodyParseMode, errorFormat);
      if (!rawBodyResult.ok) {
        return respondInvalid(typedContext, rawBodyResult.failure);
      }
      const result = spec.bodySchema.safeParse(rawBodyResult.value);
      if (!result.success) {
        return respondInvalid(typedContext, {
          kind: 'invalid_body',
          message: buildZodFailureMessage(result.error, errorFormat),
          error: result.error,
        });
      }
      parsedBody = result.data;
    }

    const outcome = await spec.handler({
      c: typedContext,
      body: parsedBody as InferOptionalZod<TBodySchema>,
      query: parsedQuery as InferOptionalZod<TQuerySchema>,
    });
    if (outcome instanceof Response) return outcome;
    return c.json(outcome, outcome.ok ? 200 : 400);
  };

  const rawMiddlewares = spec.middleware === undefined
    ? []
    : Array.isArray(spec.middleware)
      ? spec.middleware
      : [spec.middleware];
  const middlewares = rawMiddlewares.filter(
    (mw): mw is MiddlewareHandler => typeof mw === 'function',
  );

  if (middlewares.length === 0) {
    app[spec.method](spec.path, routeHandler);
  } else {
    app.on(spec.method.toUpperCase(), [spec.path], ...middlewares, routeHandler);
  }
}
