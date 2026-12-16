// effects: pure
import { follow } from "#shared/fp-cells.ts";

/** Remove trailing slashes from every non-root URL path. */
export const normalizePath = (path: string): string => {
  const end = follow(path.length, (index) =>
    index > 1 && path[index - 1] === "/" ? index - 1 : undefined,
  );
  return path.slice(0, end);
};
