/** A stable key separates two contracts that trigger the same rule. */
export interface Finding {
  key: string;
  message: string;
  rule: string;
  severity: "error" | "warning";
  start: number;
}

/** Stable identity key for grouping or deduplicating findings across revisions. */
export const findingKey = ({ rule, key }: Finding): string =>
  JSON.stringify([rule, key]);

/** Return `names` without any binding shadowed by `shadowed`, reusing the map when none overlap. */
export const withoutShadowed = (
  names: ReadonlyMap<string, string>,
  shadowed: readonly string[],
): ReadonlyMap<string, string> => {
  const hidden = shadowed.filter((name) => names.has(name));
  return hidden.length === 0
    ? names
    : new Map(names.entries().filter(([name]) => !hidden.includes(name)));
};
