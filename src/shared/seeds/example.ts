// effects: pure
/** The draft that opens the example-data page. It shows one listing, one group
 *  that holds it, and one review that talks about both. */

import {
  DEMO_GROUP_DESCRIPTIONS,
  DEMO_GROUP_NAMES,
  DEMO_LISTING_DESCRIPTIONS,
  DEMO_LISTING_LOCATIONS,
  DEMO_LISTING_NAMES,
  DEMO_NAMES,
  DEMO_REVIEW_TEXTS,
} from "#shared/demo/samples.ts";
import { requireValue } from "#shared/required-value.ts";
import type { SeedDraft } from "#shared/seeds/draft.ts";

/** Build the example draft. `today` is the review date. */
export const exampleSeedDraft = (today: string): SeedDraft => ({
  groups: [
    {
      description: requireValue(
        DEMO_GROUP_DESCRIPTIONS[0],
        "The demo groups have no description",
      ),
      hidden: false,
      isPackage: false,
      members: [0],
      name: requireValue(DEMO_GROUP_NAMES[0], "The demo groups have no name"),
    },
  ],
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
  reviews: [
    {
      date: today,
      groups: [0],
      listings: [0],
      name: requireValue(DEMO_NAMES[0], "The demo names are empty"),
      rating: "5",
      text: requireValue(DEMO_REVIEW_TEXTS[0], "The demo reviews have no text"),
      url: "",
    },
  ],
});
