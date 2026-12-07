// effects: pure
/** The draft that opens the example-data page. */

import {
  DEMO_LISTING_DESCRIPTIONS,
  DEMO_LISTING_LOCATIONS,
  DEMO_LISTING_NAMES,
} from "#shared/demo/samples.ts";
import { requireValue } from "#shared/required-value.ts";
import type { SeedDraft } from "#shared/seeds/draft.ts";

/** Build the example draft. */
export const exampleSeedDraft = (): SeedDraft => ({
  listings: [
    {
      customers: "5",
      customisableDays: false,
      date: "",
      description: requireValue(
        DEMO_LISTING_DESCRIPTIONS[0],
        "The demo listings have no description",
      ),
      durationDays: "1",
      listingType: "standard",
      location: requireValue(
        DEMO_LISTING_LOCATIONS[0],
        "The demo listings have no location",
      ),
      maxAttendees: "20",
      name: requireValue(
        DEMO_LISTING_NAMES[0],
        "The demo listings have no name",
      ),
    },
  ],
});
