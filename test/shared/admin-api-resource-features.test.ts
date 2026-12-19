import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type { AdminApiResourceName } from "#shared/admin-api-resources.ts";
import type { AdminFeatureKey } from "#shared/admin-features.ts";
import { apiRoutesByKey } from "#shared/records/api-routes.ts";

const FEATURES = {
  "attendee-statuses": [],
  attendees: [],
  attributes: ["attributes"],
  categories: ["categories"],
  "external-sources": ["externalSources"],
  groups: [],
  holidays: [],
  images: [],
  "item-links": [],
  listings: [],
  questions: ["questions"],
  redirects: [],
  reviews: [],
  "service-costs": ["servicing"],
  "service-events": ["servicing"],
  settings: [],
  "site-pages": ["site"],
  "stock-holds": ["warehouse"],
  "stock-items": ["warehouse"],
  "stock-locations": ["warehouse"],
  "stock-pools": ["warehouse"],
  warehouse: ["warehouse"],
} satisfies Record<AdminApiResourceName, AdminFeatureKey[]>;

describe("resource features", () => {
  it("gates every standard, child and custom route, except Terms and Reviews need no Site", () => {
    for (const [key, route] of apiRoutesByKey()) {
      const expected =
        route.pattern === "/api/admin/site-pages/terms"
          ? []
          : FEATURES[route.entry.path];
      expect(route.features, key).toEqual(expected);
    }
  });
});
