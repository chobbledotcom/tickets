/** One test per case for a write that answers a refusal result. */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import type { Refusal } from "#shared/param-faults.ts";

/** Register one test per case: the attempt answers the case's message as a
 *  refusal. */
export const testEachRefusal = <Input>(
  attempt: (input: Input) => Promise<unknown>,
  cases: readonly (readonly [name: string, input: Input, error: Refusal])[],
): void => {
  for (const [name, input, error] of cases) {
    it(name, async () => {
      expect(await attempt(input)).toEqual({ error, ok: false });
    });
  }
};
