import { addListingForGuide } from "#test/specs/support/listing-guides.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";
import { When } from "#test-utils/cucumber.ts";

When(
  "Sam adds a {string} listing called {word} for its guide",
  function (
    this: TicketsWorld,
    templateId: string,
    name: string,
  ): Promise<void> {
    return addListingForGuide(this, templateId, name);
  },
);
