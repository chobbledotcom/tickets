import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { attendeeAccount } from "#accounting/accounts.ts";
import {
  hasLedgerName,
  ledgerNamesPart,
} from "#features/admin/ledger/names.ts";

it("cost accounts use their listing name", () => {
  const names = {
    attendees: {
      kinds: new Map<number, string>(),
      names: new Map<number, string>(),
    },
    listings: new Map([[7, "Boiler service"]]),
    modifiers: new Map<number, string>(),
  };

  expect(hasLedgerName("cost", "7", names)).toBe(true);
  expect(hasLedgerName("cost", "8", names)).toBe(false);
});

it("uses known names or asks for the account's name", async () => {
  const account = attendeeAccount(1);
  const known = {
    attendees: {
      kinds: new Map<number, string>(),
      names: new Map([[1, "Ada Lovelace"]]),
    },
    listings: new Map<number, string>(),
    modifiers: new Map<number, string>(),
  };

  const withKnown = ledgerNamesPart({ account, known });
  expect(withKnown.reads).toHaveLength(0);
  expect((await withKnown.rows()).attendees.names).toEqual(
    known.attendees.names,
  );

  const withoutKnown = ledgerNamesPart({ account });
  expect(withoutKnown.reads).toHaveLength(1);
});
