// effects: pure
import { sumByKey } from "#fp";
import { groupToNestedMap } from "#shared/nested-map.ts";
import type {
  OrderOption,
  OrderOptionState,
  OrderPools,
} from "#shared/order/options.ts";
import { requireValue } from "#shared/required-value.ts";
import { clampDurationDays } from "#types";

/**
 * Selections are honoured in the order they were added, so an earlier choice
 * always keeps its capacity. A new selection can grey out a later option but
 * never un-selects an earlier one.
 *
 * Overlap is NOT a conflict. Two packages sharing a listing sum their
 * demand, and both stay selectable while stock covers them. The aim is to never
 * restrict what can be booked beyond stock.
 *
 * When an option no longer fits, the message names the EARLIEST selected option
 * contending for the exhausted pool.
 */

/** Pool keys: each listing's own pool and each capped group's pool. */
const listingPool = (listingId: number): string => `L${listingId}`;
const groupPool = (groupId: number): string => `G${groupId}`;

/** The undated ledger day: a listing or group judged datelessly reads as one
 * undated day, so dated and dateless pools share one ledger shape. */
const UNDATED = "";

/** Pool → day → count map shared by demand and remaining capacity ledgers. */
type PoolDayMap = Map<string, Map<string, number>>;

type PoolDayEntry = { amount: number; day: string; pool: string };

/** Every entry, as flat pool, day, and amount triples. */
const poolDayEntries = function* (source: PoolDayMap) {
  for (const [pool, byDay] of source) {
    for (const [day, amount] of byDay) yield { amount, day, pool };
  }
};

/** The pool's count on one day, or undefined when untracked. */
const countOn = (source: PoolDayMap, pool: string, day: string) =>
  source.get(pool)?.get(day);

const demandFromEntries = (entries: readonly PoolDayEntry[]): PoolDayMap =>
  new Map(
    [...Map.groupBy(entries, (entry) => entry.pool)].map(([pool, list]) => [
      pool,
      sumByKey(
        (entry: PoolDayEntry) => entry.day,
        (entry) => entry.amount,
      )(list),
    ]),
  );

/** The days one booking's demand occupies for one listing, from the spans
 * the booking declares. */
const demandDaysOf = (
  spans: ReadonlyMap<number, number>,
  pools: OrderPools,
  listingId: number,
): string[] => {
  if (pools.days.length === 0) return [UNDATED];
  if (!pools.remainingByListingDay.has(listingId)) return [UNDATED];
  const span = spans.get(listingId) ?? 1;
  return pools.days.slice(0, clampDurationDays(span));
};

/** What one booking takes from each pool: per-listing units across occupied
 * days (or one undated day without a date). Adds the same demand to each
 * shared capped group. Pool → day → units. */
const demandOfBooking = (
  unitsByListingId: ReadonlyMap<number, number>,
  spanDaysByListingId: ReadonlyMap<number, number>,
  pools: OrderPools,
): PoolDayMap =>
  demandFromEntries(
    [...unitsByListingId].flatMap(([listingId, amount]) => {
      const days = demandDaysOf(spanDaysByListingId, pools, listingId);
      const poolKeys = [
        listingPool(listingId),
        ...(pools.groupIdsByListingId.get(listingId) ?? []).map(groupPool),
      ];
      return days.flatMap((day) =>
        poolKeys.map((pool) => ({ amount, day, pool })),
      );
    }),
  );

/** What one selection of the option commits: its preview demand, the widest
 * alternative the judge answered. */
const demandOf = (option: OrderOption, pools: OrderPools): PoolDayMap =>
  demandOfBooking(option.unitsByListingId, option.spanDaysByListingId, pools);

const poolEntries = (
  toPool: (id: number) => string,
  undated: ReadonlyMap<number, number>,
  dated: ReadonlyMap<number, ReadonlyMap<string, number>>,
): PoolDayEntry[] => [
  ...[...undated].map(([id, amount]) => ({
    amount,
    day: UNDATED,
    pool: toPool(id),
  })),
  ...[...dated].flatMap(([id, byDay]) =>
    [...byDay].map(([day, amount]) => ({
      amount,
      day,
      pool: toPool(id),
    })),
  ),
];

const openLedger = (pools: OrderPools): PoolDayMap =>
  groupToNestedMap(
    (entry: PoolDayEntry) => entry.pool,
    (entry) => [entry.day, entry.amount] as const,
  )([
    ...poolEntries(
      listingPool,
      pools.remainingByListingId,
      pools.remainingByListingDay,
    ),
    ...poolEntries(
      groupPool,
      pools.remainingByGroupId,
      pools.remainingByGroupDay,
    ),
  ]);

/** A pool day the ledger cannot cover. */
type ShortPool = { day: string; pool: string };

/** The first demanded pool day the ledger cannot cover, or null when all
 * fit. The day rides along, so a blocker must hold the exact short day. */
const firstShortPool = (
  ledger: PoolDayMap,
  demand: PoolDayMap,
): ShortPool | null => {
  const short = [...poolDayEntries(demand)].find(({ amount, day, pool }) => {
    const remaining = countOn(ledger, pool, day);
    return remaining !== undefined && remaining < amount;
  });
  return short === undefined ? null : { day: short.day, pool: short.pool };
};

/** Take the demand out of every tracked pool day (demand on untracked or
 * unlimited pools needs no bookkeeping). */
const subtractDemand = (ledger: PoolDayMap, demand: PoolDayMap): PoolDayMap =>
  new Map(
    [...ledger].map(([pool, byDay]) => [
      pool,
      new Map(
        [...byDay].map(([day, remaining]) => [
          day,
          remaining - (countOn(demand, pool, day) ?? 0),
        ]),
      ),
    ]),
  );

/** Whether this option's availability can be judged right now. */
const judgeable = (option: OrderOption, dateChosen: boolean): boolean =>
  dateChosen || !option.needsDate;

/** Judge one unselected option against the cart: each rule that fails names
 * the option's state, and an option passing them all is plainly available.
 * The option is available when ANY alternative the judge answered fits
 * beside the cart — the buyer books one span, never their union. */
const judgeOption = (
  option: OrderOption,
  pools: OrderPools,
  ledger: PoolDayMap,
  committed: readonly OrderOption[],
  dateChosen: boolean,
): OrderOptionState => {
  if (!option.bookableAlone) return { kind: "unavailable" };
  if (!judgeable(option, dateChosen)) return { kind: "needs_date" };
  const bookings = option.alternatives.map((alternative) =>
    demandOfBooking(
      alternative.unitsByListingId,
      alternative.spanDaysByListingId,
      pools,
    ),
  );
  if (bookings.some((booking) => firstShortPool(ledger, booking) === null)) {
    return { kind: "available" };
  }
  // No alternative fits beside the cart. Pick one that fits a fresh ledger:
  // because it is bookable today, the cart blocks it. Name the committed
  // selection holding its exact short pool day. Only when NO alternative fits
  // a fresh ledger does the option never fit today at all. Every judged option
  // carries at least one alternative.
  const fresh = openLedger(pools);
  const chosenBooking = bookings.find(
    (booking) => firstShortPool(fresh, booking) === null,
  );
  if (chosenBooking === undefined) return { kind: "unavailable" };
  const short = requireValue(
    firstShortPool(ledger, chosenBooking),
    "judgeOption: blocked booking has no short pool",
  );
  const blocker = requireValue(
    committed.find((selected) => {
      const held = demandOf(selected, pools);
      return (held.get(short.pool)?.get(short.day) ?? 0) > 0;
    }),
    "judgeOption: no committed selection holds short pool",
  );
  return { byName: blocker.name, kind: "blocked" };
};

/**
 * Evaluate every option against the cart. `selectedKeys` lists the visitor's
 * selections in order added (unknown keys are ignored). `dateChosen` says
 * whether a date is picked so date-needing options can be judged. Returns one
 * {@link OrderOptionState} per option.
 */
export const evaluateOrder = (
  options: readonly OrderOption[],
  pools: OrderPools,
  selectedKeys: readonly string[],
  dateChosen: boolean,
): Map<string, OrderOptionState> => {
  const optionByKey = new Map(options.map((option) => [option.key, option]));
  const selections = selectedKeys.flatMap((key) => {
    const option = optionByKey.get(key);
    return option === undefined ? [] : [option];
  });
  const selectedSet = new Set(selections.map((option) => option.key));

  // Commit each selection's demand in cart order. A selection whose demand no
  // longer fits still counts as selected because the booking page is the
  // authority. Its demand still commits, so later options are judged against
  // the cart the visitor intends to book.
  const committed = selections.filter(
    (option) => option.bookableAlone && judgeable(option, dateChosen),
  );
  const committedDemand = demandFromEntries(
    committed.flatMap((option) => [...poolDayEntries(demandOf(option, pools))]),
  );
  const ledger = subtractDemand(openLedger(pools), committedDemand);

  return new Map(
    options.map((option) => [
      option.key,
      selectedSet.has(option.key)
        ? { kind: "selected" }
        : judgeOption(option, pools, ledger, committed, dateChosen),
    ]),
  );
};
