// effects: pure
import { replacing } from "#shared/replacements.ts";

/** Strip trailing slashes from a path while keeping root `"/"` intact. */
export const normalizePath = replacing([/(?!^)\/+$/, ""]);
