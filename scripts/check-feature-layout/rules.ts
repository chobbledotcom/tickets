/**
 * Pure filename-layout rules for collocated feature folders under
 * `src/features/`.
 */

export interface FeatureLayoutIssue {
  file: string;
  fix: string;
  problem: string;
  rule: string;
}

const SHARED_FEATURE_BUCKETS = new Set(["admin", "api", "app", "public"]);

/* jscpd:ignore-start -- static retired filename table, not code */
const RETIRED_NAMES = new Map([
  ["admin-api.ts", "api-routes.ts"],
  ["admin-routes.tsx", "admin-routes.ts"],
  ["api.ts", "api-routes.ts"],
  ["queries.ts", "db.ts"],
  ["records.ts", "db.ts"],
]);
/* jscpd:ignore-end */

const FEATURE_PREFIX = "src/features/";

/** Return `<feature>/<file>` for direct children of a feature folder. */
const relativeFeaturePath = (file: string): string | null => {
  const index = file.indexOf(FEATURE_PREFIX);
  if (index === -1) return null;
  const rest = file.slice(index + FEATURE_PREFIX.length);
  const slash = rest.indexOf("/");
  if (slash === -1) return null;
  const feature = rest.slice(0, slash);
  const name = rest.slice(slash + 1);
  if (name.includes("/") || SHARED_FEATURE_BUCKETS.has(feature)) return null;
  return `${feature}/${name}`;
};

const issueFor = (
  file: string,
  normalized: string,
  allNormalized: ReadonlySet<string>,
): FeatureLayoutIssue | null => {
  const slash = normalized.indexOf("/");
  const feature = normalized.slice(0, slash);
  const name = normalized.slice(slash + 1);
  const preferred = RETIRED_NAMES.get(name);
  if (preferred !== undefined) {
    return {
      file,
      fix: `rename to ${preferred}`,
      problem: `uses retired entry name "${name}"`,
      rule: "retired-name",
    };
  }
  if (
    name === "admin-templates.tsx" &&
    !allNormalized.has(`${feature}/public-templates.tsx`)
  ) {
    return {
      file,
      fix: "rename to templates.tsx",
      problem: "uses admin-templates.tsx without public-templates.tsx",
      rule: "single-surface-template",
    };
  }
  return null;
};

const byFile = (a: FeatureLayoutIssue, b: FeatureLayoutIssue): number =>
  a.file.localeCompare(b.file);

/** Find every feature folder file that still uses a retired entry name. */
export const findFeatureLayoutIssues = (
  files: readonly string[],
): FeatureLayoutIssue[] => {
  const entries = files.flatMap((file) => {
    const normalized = relativeFeaturePath(file);
    return normalized === null ? [] : [{ file, normalized }];
  });
  const allNormalized = new Set(entries.map((entry) => entry.normalized));
  return entries
    .flatMap(({ file, normalized }) => {
      const issue = issueFor(file, normalized, allNormalized);
      return issue === null ? [] : [issue];
    })
    .toSorted(byFile);
};
