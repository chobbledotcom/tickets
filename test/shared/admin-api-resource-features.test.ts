import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  ADMIN_API_RESOURCES,
  type AdminApiResource,
  type AdminApiResourceName,
} from "#shared/admin-api-resources.ts";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import { adminDestination } from "#shared/admin-surface.ts";
import { apiRecord } from "#shared/records/api-surfaces.ts";
import { recordSurfaceOf } from "#shared/rest/record-surface.ts";

type RecordName = Parameters<typeof apiRecord>[0];

/** Resources without a record. Item links only supply choices to other forms. */
const CUSTOM_DESTINATIONS = {
  attendees: ["attendeeNew", "attendeeEdit"],
  "item-links": [],
  "service-costs": ["servicingCost"],
  "service-events": ["servicing", "servicingEdit"],
  settings: ["settingsAppearance"],
  warehouse: ["stockScanner", "stockLabels", "settingsWarehouse"],
} as const satisfies Record<
  Exclude<AdminApiResourceName, RecordName>,
  readonly AdminDestinationId[]
>;

const isNonRecord = (
  name: AdminApiResourceName,
): name is keyof typeof CUSTOM_DESTINATIONS =>
  Object.hasOwn(CUSTOM_DESTINATIONS, name);

const expectPageGates = (
  api: AdminApiResource,
  destinations: readonly AdminDestinationId[],
) => {
  const expected = api.feature === undefined ? undefined : [api.feature];
  for (const id of destinations) {
    expect(adminDestination(id).features, `${api.path}: ${id}`).toEqual(
      api.path === "reviews" ? ["site"] : expected,
    );
  }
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
      "service-costs": "servicing",
      "service-events": "servicing",
      settings: undefined,
      "site-pages": "site",
      "stock-items": "warehouse",
      "stock-locations": "warehouse",
      warehouse: "warehouse",
    });
  });

  it("matches each record's page gates except for the independent Reviews API", () => {
    for (const entry of Object.values(ADMIN_API_RESOURCES)) {
      const name = entry.path;
      if (isNonRecord(name)) {
        expectPageGates(entry, CUSTOM_DESTINATIONS[name]);
        continue;
      }
      const { api, surface } = apiRecord(name);
      const { list, detail, deleteDestination } = recordSurfaceOf(surface);
      expectPageGates(api, [list, deleteDestination]);
      if (detail !== undefined) expectPageGates(api, [detail]);
    }
  });
});
