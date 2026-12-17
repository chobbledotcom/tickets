// effects: pure
/** Service events and costs for the API examples and the preview site. */

import type { servicingApiResources } from "#shared/admin-api-servicing.ts";
import type { ApiBody } from "#shared/rest/api-body-fields.ts";

const serviceExample = (
  event: ApiBody<
    (typeof servicingApiResources)["service-events"]["createBodySchema"]
  >,
  cost: Omit<
    ApiBody<
      (typeof servicingApiResources)["service-costs"]["createBodySchema"]
    >,
    "event_id"
  >,
) => ({
  // A deleted event leaves its cost reference in the ledger.
  costs: (eventId: number) =>
    [
      {
        ...cost,
        event_id: eventId,
        idempotency_key: `${cost.idempotency_key}:${eventId}`,
      },
    ] as const,
  event,
});

export const serviceExamples = (listingId: number) =>
  [
    serviceExample(
      {
        date: null,
        days: 1,
        holds: [{ listing_id: listingId, quantity: 1 }],
        name: "Stage rig check",
      },
      {
        amount: 4500,
        idempotency_key: "preview:servicing:stage-rig-check:cables",
        listing_id: listingId,
        memo: "Speaker cable replacement",
      },
    ),
    serviceExample(
      { date: "2026-11-24", days: 1, holds: [], name: "Venue insurance" },
      {
        amount: 12000,
        idempotency_key: "preview:servicing:venue-insurance:renewal",
        listing_id: null,
        memo: "Public liability renewal",
      },
    ),
  ] as const;
