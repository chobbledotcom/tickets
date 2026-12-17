// effects: pure
import { requiredMapValue } from "#fp";
import { PREVIEW_LISTINGS } from "#scripts/preview/fixtures.ts";
import type { KeyedRow } from "#scripts/preview/records.ts";
import { serviceExamples } from "#shared/admin-api-example/service-fixtures.ts";

/** Duplicate keeps the name. No row with that name is a safe cost target. */
export const planServiceEvents = (
  existing: readonly KeyedRow[],
  listingIdByName: ReadonlyMap<string, number>,
) => {
  const byName = Map.groupBy(existing, (row) => row.name);
  const listingId = requiredMapValue(listingIdByName, PREVIEW_LISTINGS[1].name);
  return serviceExamples(listingId).map(({ event, costs }) => {
    const { name } = event;
    const matches = byName.get(name) ?? [];
    if (matches.length > 1) {
      return {
        warning: `Warning: More than one service event has the name ${name}. Skipped this event and its costs.`,
      };
    }
    return {
      costs,
      event,
      lines: {
        created: `Service event ${name} created.`,
        kept: `Service event ${name} kept.`,
      },
      matches,
    };
  });
};
