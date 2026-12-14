/** Narrow Sass compiler surface used by static asset builds. */

export function compile(
  path: string,
  options?: { style?: "compressed" | "expanded" },
): { css: string; loadedUrls: URL[] };
