/**
 * The import map's `#` aliases, as TypeScript path mappings.
 *
 * TypeScript resolves modules through `paths`, and the repository resolves
 * them through Deno's import map. Neither reads the other, so the scan
 * translates one into the other and stays correct as aliases are added.
 */

/** Translate the `#` aliases into what a TypeScript program expects. A
 * trailing slash means a folder prefix, so both sides gain a `*`. A
 * repository can leave the import map out altogether, and one that does has
 * no aliases to translate rather than a fault to report. */
export const aliasPaths = (
  imports: Record<string, string> = {},
): Record<string, string[]> =>
  Object.fromEntries(
    Object.entries(imports)
      .filter(([alias]) => alias.startsWith("#"))
      .map(([alias, target]) =>
        alias.endsWith("/") ? [`${alias}*`, [`${target}*`]] : [alias, [target]],
      ),
  );
