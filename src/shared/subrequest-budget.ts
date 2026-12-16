// effects: pure
import { type StateCell, stateCell } from "#shared/fp-cells.ts";
import { namedError } from "#shared/named-error.ts";
import { createScope } from "#shared/request-scoped.ts";

/** Bunny Edge Scripting stops an incoming request after this many subrequests. */
export const BUNNY_SUBREQUEST_LIMIT = 50;

export type SubrequestKind = "database" | "external";

export type SubrequestCounts = {
  database: number;
  external: number;
  total: number;
};

type Counts = { database: number; external: number };
type BudgetState = {
  counts: StateCell<Counts>;
  limits: Counts & { total: number };
};

/**
 * This request has no subrequests left for the work it was about to start.
 *
 * Both refusals raise it: a call blocked at the cap, or work refused when its
 * reserve does not fit. Resumable callers such as the migration runner check
 * this type, not message text, to distinguish a budget stop from a defect.
 */
export class SubrequestBudgetError extends namedError(
  "SubrequestBudgetError",
) {}

const budgetScope = createScope<BudgetState>();

const freshBudget = (): BudgetState => ({
  counts: stateCell<Counts>({ database: 0, external: 0 }),
  limits: {
    database: BUNNY_SUBREQUEST_LIMIT,
    external: BUNNY_SUBREQUEST_LIMIT,
    total: BUNNY_SUBREQUEST_LIMIT,
  },
});

const usageOf = ({ database, external }: Counts): SubrequestCounts => ({
  database,
  external,
  total: database + external,
});

export const getSubrequestUsage = (): SubrequestCounts =>
  usageOf(budgetScope.current()?.counts.get() ?? { database: 0, external: 0 });

/** Whether this request carries a subrequest budget at all. A caller outside a
 *  request (a CLI or backup run) reads defaults from
 *  {@link getSubrequestRemaining} but has no cap to honour. */
export const hasSubrequestBudget = (): boolean =>
  budgetScope.current() !== undefined;

export const getSubrequestRemaining = (): SubrequestCounts => {
  const state = budgetScope.current();
  if (!state) {
    return {
      database: BUNNY_SUBREQUEST_LIMIT,
      external: BUNNY_SUBREQUEST_LIMIT,
      total: BUNNY_SUBREQUEST_LIMIT,
    };
  }
  const usage = usageOf(state.counts.get());
  return {
    database: Math.max(0, state.limits.database - usage.database),
    external: Math.max(0, state.limits.external - usage.external),
    total: Math.max(0, state.limits.total - usage.total),
  };
};

/** Leave a fixed tail for work that must still run after `fn` finishes. */
export const withSubrequestReserve = <T>(
  reserve: SubrequestCounts,
  fn: () => T,
): T => {
  const remaining = getSubrequestRemaining();
  if (
    reserve.database > remaining.database ||
    reserve.external > remaining.external ||
    reserve.total > remaining.total
  ) {
    throw new SubrequestBudgetError(
      `Subrequest reserve unavailable: need ${reserve.database} database + ` +
        `${reserve.external} external calls (${reserve.total} total), but ` +
        `${remaining.database} database + ${remaining.external} external ` +
        `calls (${remaining.total} total) remain`,
    );
  }
  return withSubrequestAllowance(
    {
      database: remaining.database - reserve.database,
      external: remaining.external - reserve.external,
      total: remaining.total - reserve.total,
    },
    fn,
  );
};

export const runWithSubrequestBudget = <T>(fn: () => T): T =>
  budgetScope.run(freshBudget(), fn);

const applyAllowance = <T>(
  parent: BudgetState,
  allowance: SubrequestCounts,
  fn: () => T,
): T => {
  const usage = usageOf(parent.counts.get());
  const cap = (key: keyof SubrequestCounts): number =>
    Math.min(parent.limits[key], usage[key] + allowance[key]);
  return budgetScope.run(
    {
      counts: parent.counts,
      limits: {
        database: cap("database"),
        external: cap("external"),
        total: cap("total"),
      },
    },
    fn,
  );
};

export const withSubrequestAllowance = <T>(
  allowance: SubrequestCounts,
  fn: () => T,
): T => {
  const parent = budgetScope.current();
  if (!parent) {
    const fresh = freshBudget();
    return budgetScope.run(fresh, () => applyAllowance(fresh, allowance, fn));
  }
  return applyAllowance(parent, allowance, fn);
};

/**
 * Count one subrequest, throwing when it takes the budget over its limit.
 *
 * Setting `enforce: false` still counts the call for later totals, but never
 * throws. Use it for mandatory cleanup (such as a transaction rollback) that
 * must run after the budget runs out. Blocking cleanup leaves the transaction
 * open. Hiding it under-counts calls and lets a later call slip past the guard.
 */
export const countSubrequest = (
  kind: SubrequestKind,
  operation: string,
  enforce = true,
): void => {
  const state = budgetScope.current();
  if (!state) return;
  const current = state.counts.get();
  const nextCounts = { ...current, [kind]: current[kind] + 1 };
  const usage = usageOf(nextCounts);
  if (
    enforce &&
    (nextCounts[kind] > state.limits[kind] || usage.total > state.limits.total)
  ) {
    throw new SubrequestBudgetError(
      `Subrequest allowance exceeded: ${usage.database} database + ` +
        `${usage.external} external calls. Blocked ${kind} operation: ${operation}`,
    );
  }
  state.counts.write(nextCounts);
};

export const countExternalSubrequest = (operation: string): void =>
  countSubrequest("external", operation);
