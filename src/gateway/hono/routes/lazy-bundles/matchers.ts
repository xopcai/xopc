import type { Hono } from 'hono';

import type { GatewayService } from '../../../service.js';
import type { AuthenticatedRouteDeps } from '../deps.js';

export type PathMatcher = (path: string) => boolean;

export type AuthenticatedRouteRegister = (authenticated: Hono, deps: AuthenticatedRouteDeps) => void;
export type AppRouteRegister = (app: Hono, service: GatewayService) => void;

export type AuthenticatedLazyRouteBundle = {
  id: string;
  samplePaths: readonly string[];
  match: PathMatcher;
  /** When set, rejected with 403 `unavailable_in_cloud_cell` in hosted Cloud Cells (`XOPC_CLOUD_CELL=true`). */
  blockedInCloudCell?: string;
  load: () => Promise<{ register: AuthenticatedRouteRegister }>;
};

export type AppLazyRouteBundle = {
  id: string;
  prefixes: readonly string[];
  samplePaths: readonly string[];
  match: PathMatcher;
  /** When set, rejected with 403 `unavailable_in_cloud_cell` in hosted Cloud Cells (`XOPC_CLOUD_CELL=true`). */
  blockedInCloudCell?: string;
  load: () => Promise<{ registerOnApp: AppRouteRegister }>;
};

/** Declarative matcher paired with derived anti-shadowing sample paths. */
export type RouteMatcherSpec = {
  match: PathMatcher;
  samplePaths: readonly string[];
};

export type LazyBundleOptions = {
  blockedInCloudCell?: string;
  samplePaths?: readonly string[];
};

function escapeRegexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function materializeTemplateSample(template: string): string {
  return template
    .split('/')
    .map((segment) => (segment.startsWith(':') ? 'sample-1' : segment))
    .join('/');
}

/** Matches only exact pathname strings. */
export function exactPaths(...paths: readonly string[]): PathMatcher {
  const exactSet = new Set(paths);
  return (path) => exactSet.has(path);
}

/** Matches any path equal to `prefix` or starting with `${prefix}/` (segment-boundary safe). */
export function prefixPaths(...prefixes: readonly string[]): PathMatcher {
  return (path) => prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

/**
 * Matches `<basePrefix>/<single-segment>/<subpath>` for any declared subpath.
 * Example: `resourceSubpaths('/api/sessions', ['input-control', 'handoff'])`.
 */
export function resourceSubpaths(
  basePrefix: string,
  subpaths: readonly string[],
): PathMatcher {
  if (subpaths.length === 0) return () => false;
  const escapedBase = escapeRegexLiteral(basePrefix.replace(/\/+$/, ''));
  const escapedSubpaths = subpaths.map((sub) =>
    sub.split('/').map(escapeRegexLiteral).join('\\/'),
  );
  const pattern = new RegExp(`^${escapedBase}\\/[^/]+\\/(?:${escapedSubpaths.join('|')})$`);
  return (path) => pattern.test(path);
}

/**
 * Matches `<basePrefix>/<single-segment>/<subpath>` and any nested path beneath it.
 * Example: `resourcePrefixSubpaths('/api/notes', ['hosted-publications'])`.
 */
export function resourcePrefixSubpaths(
  basePrefix: string,
  subpaths: readonly string[],
): PathMatcher {
  if (subpaths.length === 0) return () => false;
  const escapedBase = escapeRegexLiteral(basePrefix.replace(/\/+$/, ''));
  const escapedSubpaths = subpaths.map((sub) =>
    sub.split('/').map(escapeRegexLiteral).join('\\/'),
  );
  const pattern = new RegExp(
    `^${escapedBase}\\/[^/]+\\/(?:${escapedSubpaths.join('|')})(?:\\/.*)?$`,
  );
  return (path) => pattern.test(path);
}

/** Compiles Hono-style parameterized route templates (`:param` matches `[^/]+`). */
export function routeTemplates(...templates: readonly string[]): PathMatcher {
  const compiled = templates.map((template) => {
    const regexBody = template
      .split('/')
      .map((segment) => (segment.startsWith(':') ? '[^/]+' : escapeRegexLiteral(segment)))
      .join('\\/');
    return new RegExp(`^${regexBody}$`);
  });
  return (path) => compiled.some((re) => re.test(path));
}

/** Combines multiple path matchers with logical OR. */
export function anyOfMatchers(...matchers: readonly PathMatcher[]): PathMatcher {
  return (path) => matchers.some((matcher) => matcher(path));
}

/** Matches `include` unless `exclude` also matches. */
export function excludePaths(include: PathMatcher, exclude: PathMatcher): PathMatcher {
  return (path) => include(path) && !exclude(path);
}

export function exact(...paths: readonly string[]): RouteMatcherSpec {
  return { match: exactPaths(...paths), samplePaths: paths };
}

export function prefix(...prefixes: readonly string[]): RouteMatcherSpec {
  return { match: prefixPaths(...prefixes), samplePaths: prefixes };
}

export function templates(...routeList: readonly string[]): RouteMatcherSpec {
  return {
    match: routeTemplates(...routeList),
    samplePaths: [...new Set(routeList.map(materializeTemplateSample))],
  };
}

export function subpaths(basePrefix: string, subs: readonly string[]): RouteMatcherSpec {
  const base = basePrefix.replace(/\/+$/, '');
  return {
    match: resourceSubpaths(base, subs),
    samplePaths: subs.map((sub) => `${base}/sample-1/${sub}`),
  };
}

export function prefixSubpaths(basePrefix: string, subs: readonly string[]): RouteMatcherSpec {
  const base = basePrefix.replace(/\/+$/, '');
  return {
    match: resourcePrefixSubpaths(base, subs),
    samplePaths: subs.map((sub) => `${base}/sample-1/${sub}`),
  };
}

export function regex(pattern: RegExp, ...samplePaths: readonly string[]): RouteMatcherSpec {
  return { match: (path) => pattern.test(path), samplePaths };
}

export function anyOf(...specs: readonly RouteMatcherSpec[]): RouteMatcherSpec {
  return {
    match: anyOfMatchers(...specs.map((spec) => spec.match)),
    samplePaths: [...new Set(specs.flatMap((spec) => spec.samplePaths))],
  };
}

export function exclude(spec: RouteMatcherSpec, excludeMatcher: PathMatcher): RouteMatcherSpec {
  return {
    match: excludePaths(spec.match, excludeMatcher),
    samplePaths: spec.samplePaths.filter((path) => !excludeMatcher(path)),
  };
}

export function authBundle(
  id: string,
  spec: RouteMatcherSpec,
  loadRegister: () => Promise<AuthenticatedRouteRegister>,
  options?: LazyBundleOptions,
): AuthenticatedLazyRouteBundle {
  return {
    id,
    ...(options?.blockedInCloudCell ? { blockedInCloudCell: options.blockedInCloudCell } : {}),
    samplePaths: options?.samplePaths ?? spec.samplePaths,
    match: spec.match,
    load: async () => ({ register: await loadRegister() }),
  };
}

export function appBundle(
  id: string,
  prefixes: readonly string[],
  spec: RouteMatcherSpec,
  loadRegisterOnApp: () => Promise<AppRouteRegister>,
  options?: LazyBundleOptions,
): AppLazyRouteBundle {
  return {
    id,
    prefixes,
    ...(options?.blockedInCloudCell ? { blockedInCloudCell: options.blockedInCloudCell } : {}),
    samplePaths: options?.samplePaths ?? spec.samplePaths,
    match: spec.match,
    load: async () => ({ registerOnApp: await loadRegisterOnApp() }),
  };
}
