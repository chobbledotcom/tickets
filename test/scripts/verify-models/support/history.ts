import { expect } from "@std/expect";
import type { TlaRecord } from "#scripts/verify-models/compiler/data.ts";
import { predicate } from "./symbolic-reader.ts";

/** Check the named guard and the choice that the checker sees. A different
 * action can permit the same pair of states. */
export const symbolicHistory = (data: string) => {
  const read = predicate(data);
  const start = read("InitialValues");
  const safe = read("Allowed");
  const advance = read("Advance");
  const edge =
    (permitted: boolean) =>
    (name: string, before: TlaRecord, patch: TlaRecord = {}) => {
      const after = { ...before, ...patch };
      expect(safe(before)).toBe(true);
      expect(read(name)(before, after)).toBe(permitted);
      expect(advance(before, after)).toBe(permitted);
      if (permitted) expect(safe(after)).toBe(true);
      return after;
    };
  return {
    expectBlocked: edge(false),
    expectEdge: edge(true),
    read,
    safe,
    start,
  };
};
