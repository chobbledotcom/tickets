import { routePathPatternToRegex } from "#shared/route-pattern.ts";

export const routeParts = (
  route: string,
): readonly [method: string, path: string] => {
  const boundary = route.indexOf(" ");
  if (boundary === -1) throw new Error(`Invalid route: ${route}`);
  return [route.slice(0, boundary), route.slice(boundary + 1)];
};

/** Match a concrete path, not the names of its route parameters. */
export const routeServes = (pattern: string, path: string): boolean =>
  routePathPatternToRegex(pattern).test(path);
