// effects: pure
import { replacing } from "#shared/replacements.ts";

/** Strip trailing slashes from a path while keeping root `"/"` intact. */
export const normalizePath = replacing([/(?!^)\/+$/, ""]);

export const hrefWithParams = (
  path: string,
  params: URLSearchParams,
): string => {
  const query = params.toString();
  return query ? `${path}?${query}` : path;
};
