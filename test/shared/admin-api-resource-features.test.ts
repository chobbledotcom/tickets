import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  ADMIN_API_RESOURCES,
  type AdminApiResource,
  type AdminApiResourceName,
} from "#shared/admin-api-resources.ts";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import { adminDestination } from "#shared/admin-surface.ts";

/** Admin surface list destination backing each JSON API resource, when one exists. */
const RESOURCE_DESTINATION: Partial<
  Record<AdminApiResourceName, AdminDestinationId>
> = {
  "attendee-statuses": "statuses",
  attendees: "attendees",
  attributes: "attributes",
  categories: "categories",
  "external-sources": "externalSources",
  groups: "groups",
  holidays: "holidays",
  images: "images",
  listings: "listings",
  questions: "questions",
  redirects: "redirects",
  settings: "settings",
  "site-pages": "sitePages",
  "stock-items": "stockItems",
  "stock-locations": "stockLocations",
  warehouse: "settingsWarehouse",
};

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
      settings: undefined,
      "site-pages": "site",
      "stock-items": "warehouse",
      "stock-locations": "warehouse",
      warehouse: "warehouse",
    });
  });

  it("matches the admin surface feature gate for every paired HTML destination", () => {
    const mismatches = (
      Object.entries(RESOURCE_DESTINATION) as [
        AdminApiResourceName,
        AdminDestinationId,
      ][]
    ).flatMap(([resourceName, destinationId]) => {
      const apiFeature = (ADMIN_API_RESOURCES[resourceName] as AdminApiResource)
        .feature;
      const htmlFeatures = adminDestination(destinationId).features;
      const expected = apiFeature === undefined ? undefined : [apiFeature];
      return JSON.stringify(htmlFeatures) === JSON.stringify(expected)
        ? []
        : [
            `${resourceName} (${apiFeature ?? "none"}) != ${destinationId} (${htmlFeatures?.join("+") ?? "none"})`,
          ];
    });
    expect(mismatches).toEqual([]);
  });
});
