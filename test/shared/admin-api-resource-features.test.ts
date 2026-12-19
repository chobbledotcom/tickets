import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  ADMIN_API_RESOURCES,
  type AdminApiResource,
} from "#shared/admin-api-resources.ts";

describe("resource features", () => {
  it("each resource carries its feature, or none", () => {
    const entries: readonly AdminApiResource[] =
      Object.values(ADMIN_API_RESOURCES);
    const features = Object.fromEntries(
      entries.map((entry) => [entry.path, entry.feature]),
    );

    expect(features).toEqual({
      "attendee-statuses": undefined,
      attendees: undefined,
      attributes: "attributes",
      categories: "categories",
      "external-sources": "externalSources",
      groups: undefined,
      holidays: undefined,
      images: undefined,
      "item-links": undefined,
      listings: undefined,
      questions: "questions",
      redirects: undefined,
      reviews: undefined,
      "service-costs": "servicing",
      "service-events": "servicing",
      settings: undefined,
      "site-pages": "site",
      "stock-allocations": "warehouse",
      "stock-holds": "warehouse",
      "stock-items": "warehouse",
      "stock-locations": "warehouse",
      "stock-pools": "warehouse",
      warehouse: "warehouse",
    });
  });
});
