/**
 * The docs as one viewer of one site sees them. A feature that is off, or a
 * key the viewer cannot set, is absent. Everything else is as the whole docs
 * show it.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import type { AdminFeatureKey } from "#shared/admin/features.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api/resources.ts";
import type {
  DocsView,
  EndpointDoc,
} from "#shared/admin-api-example/endpoint-doc.ts";
import { apiDocs } from "#shared/admin-api-example/index.ts";
import type { WriteAccess } from "#shared/rest/field-specs.ts";
import {
  ADMIN_API_ENDPOINTS,
  documented,
  documentedRoutes,
  everyFeature,
  jsonLeaves,
  OPEN_ACCESS,
  OPEN_VIEW,
  PUBLIC_API_ENDPOINTS,
} from "./helpers.ts";

type ViewChanges = {
  features?: Partial<WriteAccess["features"]>;
  locks?: Partial<WriteAccess["locks"]>;
  off?: AdminFeatureKey[];
};

/** Both doc sets for a site with the given changes to the open view. */
const allDocsWith = (
  changes: ViewChanges,
): { admin: EndpointDoc[]; public: EndpointDoc[] } => {
  const view: DocsView = {
    access: {
      features: { ...OPEN_ACCESS.features, ...changes.features },
      locks: { ...OPEN_ACCESS.locks, ...changes.locks },
    },
    features: {
      ...everyFeature(true),
      ...Object.fromEntries((changes.off ?? []).map((key) => [key, false])),
    },
  };
  return apiDocs(view);
};

/** The admin docs of a site with the given changes to the open view. */
const docsWith = (changes: ViewChanges): EndpointDoc[] =>
  allDocsWith(changes).admin;

const BUILDER_KEYS = [
  "assign_built_site",
  "initial_site_months",
  "months_per_unit",
];

/** Every key that any body of the docs holds, at any depth. */
const keysIn = (
  docs: EndpointDoc[],
  part: "request" | "response",
): Set<string> =>
  new Set(
    docs.flatMap((endpoint) => {
      const body = endpoint[part];
      return body === undefined
        ? []
        : jsonLeaves(JSON.parse(body), "body").flatMap((leaf) =>
            leaf.where
              .split(/[.[\]]/)
              .filter((piece) => /^[a-z_]+$/.test(piece)),
          );
    }),
  );

/** Every key the field tables of the docs name. */
const fieldKeysIn = (docs: EndpointDoc[]): Set<string> =>
  new Set(
    docs.flatMap((endpoint) => (endpoint.fields ?? []).map((row) => row.key)),
  );

/** Which of the keys the docs show anywhere: a table, a request, an answer. */
const shownAnywhere = (docs: EndpointDoc[], keys: string[]): string[] => {
  const shown = new Set([
    ...fieldKeysIn(docs),
    ...keysIn(docs, "request"),
    ...keysIn(docs, "response"),
  ]);
  return keys.filter((key) => shown.has(key));
};

const routesUnder = (docs: EndpointDoc[], path: string): string[] =>
  documentedRoutes(docs).filter((route) => route.includes(path));

describe("the docs one viewer sees", () => {
  it("the open view shows each feature key somewhere", () => {
    expect(
      shownAnywhere(ADMIN_API_ENDPOINTS, [
        ...BUILDER_KEYS,
        "uses_logistics",
        "split_logistics_agents",
        "attribute_option_ids",
        "category_ids",
      ]),
    ).toEqual([
      ...BUILDER_KEYS,
      "uses_logistics",
      "split_logistics_agents",
      "attribute_option_ids",
      "category_ids",
    ]);
  });

  it("shows the review import capability only to an owner with External sources on", () => {
    for (const [changes, enabled] of [
      [{}, true],
      [{ off: ["externalSources"] }, undefined],
      [{ locks: { nonOwner: true } }, undefined],
    ] satisfies [ViewChanges, boolean | undefined][]) {
      const docs = docsWith(changes);
      const example = documented(docs, "GET", "/api/admin/reviews");
      const list = v.parse(
        ADMIN_API_RESOURCES.reviews.listSchema,
        JSON.parse(example.response),
      );
      expect(list.external_ids_enabled).toBe(enabled);
    }
  });

  it("rejects a review list with a non-boolean import capability", () => {
    const result = v.safeParse(ADMIN_API_RESOURCES.reviews.listSchema, {
      external_ids_enabled: "true",
      reviews: [],
    });
    expect(result.success).toBe(false);
  });

  it("site building off shows no site building key in a table, a request, or an answer", () => {
    const docs = docsWith({ features: { builder: false } });

    expect(shownAnywhere(docs, BUILDER_KEYS)).toEqual([]);
    expect(shownAnywhere(docs, ["uses_logistics", "closes_at"])).toEqual([
      "uses_logistics",
      "closes_at",
    ]);
  });

  it("logistics off shows no logistics key, on a listing or on an attendee", () => {
    const docs = docsWith({ features: { logistics: false } });

    expect(
      shownAnywhere(docs, ["uses_logistics", "split_logistics_agents"]),
    ).toEqual([]);
    expect(shownAnywhere(docs, BUILDER_KEYS)).toEqual(BUILDER_KEYS);
  });

  it("attributes or categories off removes its listing key and its routes", () => {
    for (const [feature, key, path] of [
      ["attributes", "attribute_option_ids", "/api/admin/attributes"],
      ["categories", "category_ids", "/api/admin/categories"],
    ] as const) {
      const { admin, public: publicDocs } = allDocsWith({
        features: { [feature]: false },
        off: [feature],
      });

      expect(shownAnywhere(admin, [key])).toEqual([]);
      expect(routesUnder(admin, path)).toEqual([]);
      expect(routesUnder(admin, "/api/admin/listings")).toEqual(
        routesUnder(ADMIN_API_ENDPOINTS, "/api/admin/listings"),
      );
      if (feature === "categories") {
        const group = documented(admin, "GET", "/api/admin/groups/:groupId");
        expect(JSON.parse(group.response).group).not.toHaveProperty(key);
        expect(shownAnywhere(admin, ["public_listings_mode"])).toEqual([]);
        expect(routesUnder(publicDocs, "/api/categories")).toEqual([]);
      }
    }
  });

  it("keeps stock status filters when attribute filters are unavailable", () => {
    const stockFilters = (docs: EndpointDoc[]) =>
      documented(docs, "GET", "/api/admin/stock-items").description;
    const without = stockFilters(
      docsWith({ features: { attributes: false }, off: ["attributes"] }),
    );

    expect(stockFilters(ADMIN_API_ENDPOINTS)).toContain("attribute_<id>");
    expect(without).not.toContain("attribute_<id>");
    expect(without).toContain("include_sublocations");
    expect(without).toContain(
      "Repeat status or separate its values with commas",
    );
  });

  it("each resource of a feature leaves the docs with its feature, and no other does", () => {
    const routesWithout = (key: AdminFeatureKey) =>
      documentedRoutes(docsWith({ off: [key] }));
    const without = (path: string) =>
      documentedRoutes(ADMIN_API_ENDPOINTS).filter(
        (route) => !route.includes(path),
      );

    expect(routesWithout("questions")).toEqual(without("/api/admin/questions"));
    expect(routesWithout("categories")).toEqual(
      without("/api/admin/categories"),
    );
    expect(routesWithout("servicing")).toEqual(without("/api/admin/service-"));
    expect(routesWithout("site")).toEqual(without("/api/admin/site-pages"));
    expect(routesWithout("externalSources")).toEqual(
      without("/api/admin/external-sources"),
    );
    expect(routesWithout("money")).toEqual(
      documentedRoutes(ADMIN_API_ENDPOINTS),
    );
  });

  it("a key the demo locks leaves the table and the requests, and stays in the answers", () => {
    const docs = docsWith({ locks: { demo: true } });

    expect(fieldKeysIn(docs).has("webhook_url")).toBe(false);
    expect(keysIn(docs, "request").has("webhook_url")).toBe(false);
    expect(keysIn(docs, "response").has("webhook_url")).toBe(true);
    expect(fieldKeysIn(ADMIN_API_ENDPOINTS).has("webhook_url")).toBe(true);
  });

  it("every key of a request example has a row in its table, in every view", () => {
    const views = [
      docsWith({}),
      docsWith({
        features: { attributes: false, builder: false, logistics: false },
      }),
      docsWith({ locks: { demo: true, editor: true, nonOwner: true } }),
    ];
    const strays = views.flatMap((docs) =>
      docs.flatMap((endpoint) => {
        if (endpoint.fields === undefined || endpoint.request === undefined) {
          return [];
        }
        const rows = new Set(endpoint.fields.map((row) => row.key));
        return Object.keys(JSON.parse(endpoint.request))
          .filter((key) => !rows.has(key))
          .map((key) => `${endpoint.method} ${endpoint.path} ${key}`);
      }),
    );

    expect(strays).toEqual([]);
  });

  it("the open view is the whole docs", () => {
    expect(apiDocs(OPEN_VIEW)).toEqual({
      admin: ADMIN_API_ENDPOINTS,
      public: PUBLIC_API_ENDPOINTS,
    });
    expect(docsWith({})).toEqual(ADMIN_API_ENDPOINTS);
  });
});
