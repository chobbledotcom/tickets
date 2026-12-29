// effects: pure
import { sameAccount } from "./account.ts";
import type { AccountRef, Transfer } from "./types.ts";

/**
 * Which parts of a leg to match. An omitted field matches any value, so
 * `{ kind }` matches on kind alone, `{ kind, from }` also pins the source
 * account, and `{ kind, from, to }` pins both sides.
 */
export type LegSpec = {
  readonly kind?: string;
  readonly from?: AccountRef;
  readonly to?: AccountRef;
};

/**
 * A check that keeps legs matching every field the spec names. The single home
 * for "is this the leg I mean" in memory. The source and destination are
 * compared with {@link sameAccount}, so no caller re-inlines the (type, id)
 * equality.
 */
export const legMatches =
  (spec: LegSpec): ((leg: Transfer) => boolean) =>
  (leg) =>
    (spec.kind === undefined || leg.kind === spec.kind) &&
    (spec.from === undefined || sameAccount(leg.source, spec.from)) &&
    (spec.to === undefined || sameAccount(leg.destination, spec.to));
