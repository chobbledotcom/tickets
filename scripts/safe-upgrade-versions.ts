/** Parse package version lists from npm and JSR registry payloads. */

import * as v from "valibot";

export interface VersionInfo {
  publishedAt: Date;
  version: string;
}

export const isStableSemver = (version: string): boolean =>
  /^\d+\.\d+\.\d+$/.test(version);

const NpmPackageSchema = v.object({
  time: v.pipe(
    v.record(v.string(), v.unknown()),
    v.transform((entries): VersionInfo[] =>
      Object.entries(entries).flatMap(([version, dateStr]) =>
        isStableSemver(version) && typeof dateStr === "string"
          ? [{ publishedAt: new Date(dateStr), version }]
          : [],
      ),
    ),
  ),
});

const JsrVersionEntrySchema = v.object({
  createdAt: v.string(),
  version: v.string(),
});

const JsrVersionsSchema = v.union([
  v.array(JsrVersionEntrySchema),
  v.pipe(
    v.object({
      items: v.optional(v.array(JsrVersionEntrySchema), []),
    }),
    v.transform(({ items }) => items),
  ),
]);

export const parseNpmVersions = (payload: unknown): VersionInfo[] =>
  v.parse(NpmPackageSchema, payload).time;

export const parseJsrVersions = (payload: unknown): VersionInfo[] =>
  v
    .parse(JsrVersionsSchema, payload)
    .filter((entry) => isStableSemver(entry.version))
    .map((entry) => ({
      publishedAt: new Date(entry.createdAt),
      version: entry.version,
    }));

/** Replace the trailing version range of an `npm:`/`jsr:` specifier with `^newVersion`. */
export const replaceSpecifierVersion = (
  oldSpec: string,
  newVersion: string,
): string => `${oldSpec.slice(0, oldSpec.lastIndexOf("@") + 1)}^${newVersion}`;
