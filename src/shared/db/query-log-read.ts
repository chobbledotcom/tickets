// effects: pure
/** Request-scoped SQL log readers and wall-clock math for the debug footer. */

import { map, pipe, reduce } from "#fp";
import { currentRequestStore, storeSlot } from "#shared/request-context.ts";

/** A single logged query. */
export type QueryLogEntry = {
  sql: string;
  durationMs: number;
  /** `performance.now()` captured when the query starts. */
  startedAtMs: number;
};

export type QueryLogState = {
  databaseRoundTrips: number;
  enabled: boolean;
  entries: QueryLogEntry[];
  startTime: number;
  /** Whether the admin debug footer can show the captured queries. */
  footerVisible: boolean;
  /** Per-request count of each read SQL string for the N+1 guard. */
  readCounts: Map<string, number>;
};

const freshState = (): QueryLogState => ({
  databaseRoundTrips: 0,
  enabled: false,
  entries: [],
  footerVisible: false,
  readCounts: new Map(),
  startTime: 0,
});

const fallbackState: QueryLogState = freshState();

/** Read this request's query-log state, or the empty fallback outside a request. */
const getState = (): QueryLogState =>
  currentRequestStore()?.queryLog || fallbackState;

/** The query-log slot on the request store, allocated on the first DB call. */
export const QUERY_LOG_SLOT = storeSlot("queryLog", freshState);

/** Whether the admin debug footer can show the captured queries. */
export const isFooterDebugEnabled = (): boolean => getState().footerVisible;

/** Return the start time that enableQueryLog records. */
export const getQueryLogStartTime = (): number => getState().startTime;

/** Return a snapshot of all logged queries. */
export const getQueryLog = (): QueryLogEntry[] => [...getState().entries];

/** A query's [start, end) window on the `performance.now()` clock. */
type Interval = readonly [start: number, end: number];

/** Reduce accumulator for the open interval and the settled total. */
type MergedSpan = {
  readonly total: number;
  readonly start: number;
  readonly end: number;
};

const intervalOf = (entry: QueryLogEntry): Interval => [
  entry.startedAtMs,
  entry.startedAtMs + entry.durationMs,
];

const mergeInterval = (
  span: MergedSpan,
  [start, end]: Interval,
): MergedSpan => {
  if (start > span.end) {
    return {
      end,
      start,
      total: span.total + (span.end - span.start),
    };
  }
  return end > span.end ? { ...span, end } : span;
};

/**
 * Wall-clock milliseconds during which at least one query runs.
 * Overlapping intervals merge so concurrent reads count once.
 */
export const sqlWallClockMs = (entries: readonly QueryLogEntry[]): number => {
  const intervals = pipe(map(intervalOf), (list: readonly Interval[]) =>
    list.toSorted((a, b) => a[0] - b[0]),
  )(entries);
  const [first] = intervals;
  if (!first) return 0;
  const [firstStart, firstEnd] = first;
  const merged = reduce(mergeInterval, {
    end: firstEnd,
    start: firstStart,
    total: 0,
  })(intervals);
  return merged.total + (merged.end - merged.start);
};
