// effects: pure
/** Strip trailing slashes from a path while keeping root `"/"` intact. */
export const normalizePath = (path: string): string =>
  path.length <= 1 ? path : path.replace(/\/+$/, "") || "/";
