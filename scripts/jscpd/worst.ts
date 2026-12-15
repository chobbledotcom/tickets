/**
 * Find the worst duplication in a jscpd report. jscpd reports pairs, so the
 * pairs that share a place join into one family: one piece of code and every
 * place it appears. The worst family appears in the most places, then holds
 * the most tokens.
 */

import * as v from "valibot";
import { groupToMap, iterateUntil, map, pipe, sort } from "#fp";

const ReportPlaceSchema = v.object({
  end: v.number(),
  name: v.string(),
  start: v.number(),
});

const ReportSchema = v.object({
  duplicates: v.array(
    v.object({
      firstFile: ReportPlaceSchema,
      secondFile: ReportPlaceSchema,
      tokens: v.number(),
    }),
  ),
});

/** A line range in one file. */
export type Place = { end: number; file: string; start: number };

export type ClonePair = { first: Place; second: Place; tokens: number };

export type CloneFamily = { places: Place[]; tokens: number };

const toPlace = ({
  end,
  name,
  start,
}: v.InferOutput<typeof ReportPlaceSchema>): Place => ({
  end,
  file: name,
  start,
});

/** The clone pairs in a parsed jscpd JSON report. */
export const readClonePairs = (report: unknown): ClonePair[] =>
  v
    .parse(ReportSchema, report)
    .duplicates.map(({ firstFile, secondFile, tokens }) => ({
      first: toPlace(firstFile),
      second: toPlace(secondFile),
      tokens,
    }));

/** Keep only clone pairs where at least one side sits under `tree` relative
 * to `root`. Used by cross-tree scans (helpers, specs) so pairs wholly inside
 * `src/` are counted only once, by the `main` scan. */
export const pairsTouchingTree = (
  pairs: readonly ClonePair[],
  root: string,
  tree: string,
): ClonePair[] => {
  const cleanTree = tree.replace(/^\/+|\/+$/g, "");
  const prefix = `${root.replace(/\/+$/, "")}/${cleanTree}/`;
  return pairs.filter(
    ({ first, second }) =>
      first.file.startsWith(prefix) || second.file.startsWith(prefix),
  );
};

/** Where one place sits. Two reports of the same place share this key. */
const placeKey = ({ end, file, start }: Place): string =>
  `${file}:${start}-${end}`;
/** Follows the links from a place to the place that leads its family. A place
 * with no link leads its own family. */
const familyLeader = (
  leaders: ReadonlyMap<string, string>,
  key: string,
): string =>
  iterateUntil(key, (current) => {
    const next = leaders.get(current);
    return next === undefined
      ? { done: true, value: current }
      : { done: false, next };
  });

/** Puts both places of each pair in one family. */
const linkPairs = (pairs: ClonePair[]): Map<string, string> => {
  const leaders = new Map<string, string>();
  for (const { first, second } of pairs) {
    const firstLeader = familyLeader(leaders, placeKey(first));
    const secondLeader = familyLeader(leaders, placeKey(second));
    if (firstLeader !== secondLeader) {
      // single-assignment-ignore: links union-find roots in O(1)
      leaders.set(firstLeader, secondLeader);
    }
  }
  return leaders;
};

const byFileThenStart = (a: Place, b: Place): number =>
  a.file.localeCompare(b.file) || a.start - b.start;

/** Merge one run of overlapping windows starting at `initial`. */
const extendRun = (
  sorted: readonly Place[],
  startIndex: number,
  initial: Place,
): { merged: Place; nextIndex: number } =>
  iterateUntil<
    { index: number; merged: Place },
    { merged: Place; nextIndex: number }
  >({ index: startIndex, merged: initial }, ({ index, merged }) => {
    const next = sorted[index];
    if (next?.file === merged.file && next.start <= merged.end) {
      return {
        done: false,
        next: {
          index: index + 1,
          merged: { ...merged, end: Math.max(merged.end, next.end) },
        },
      };
    }
    return { done: true, value: { merged, nextIndex: index } };
  });

/** Counts overlapping windows over one stretch of a file as one place. */
const joinOverlaps = (places: Place[]): Place[] => {
  const sorted = sort(byFileThenStart)(places);
  const joined: Place[] = [];
  iterateUntil<number, void>(0, (index) => {
    const first = sorted[index];
    if (first === undefined) return { done: true, value: undefined };
    const { merged, nextIndex } = extendRun(sorted, index + 1, first);
    // single-assignment-ignore: appends merged overlap interval in O(n)
    joined.push(merged);
    return { done: false, next: nextIndex };
  });
  return joined;
};

const familyOf = (pairs: ClonePair[]): CloneFamily => ({
  places: joinOverlaps(pairs.flatMap(({ first, second }) => [first, second])),
  tokens: Math.max(...pairs.map(({ tokens }) => tokens)),
});

const worseFirst = (a: CloneFamily, b: CloneFamily): number =>
  b.places.length - a.places.length || b.tokens - a.tokens;

/** Every clone family, the worst first. */
export const rankCloneFamilies = (pairs: ClonePair[]): CloneFamily[] => {
  const leaders = linkPairs(pairs);
  return pipe(
    groupToMap(
      (pair: ClonePair) => familyLeader(leaders, placeKey(pair.first)),
      (pair: ClonePair) => pair,
    ),
    (families: Map<string, ClonePair[]>) => [...families.values()],
    map(familyOf),
    sort(worseFirst),
  )(pairs);
};

const PLACES_SHOWN = 10;

const placeLine =
  (root: string) =>
  ({ end, file, start }: Place): string =>
    `  ${file.startsWith(`${root}/`) ? file.slice(root.length + 1) : file}:${start}-${end}`;

/** The alert for the worst family of one scan. `root` is cut from the front
 * of each file path. */
export const describeWorstFamily = (
  scan: string,
  families: CloneFamily[],
  root: string,
): string[] => {
  const [worst] = families;
  if (worst === undefined) return [`${scan}: no duplication found.`];
  const hidden = worst.places.length - PLACES_SHOWN;
  return [
    `${scan}: the worst duplication appears in ${worst.places.length} places, with ${worst.tokens} tokens.`,
    ...worst.places.slice(0, PLACES_SHOWN).map(placeLine(root)),
    ...(hidden > 0 ? [`  and ${hidden} more places.`] : []),
  ];
};
