/**
 * The docs as one viewer of one site sees them. A feature that is off, or a
 * key the viewer cannot set, is absent. Everything else is as the whole docs
 * show it.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type {
  DocsView,
  EndpointDoc,
} from "#shared/admin-api-example/endpoint-doc.ts";
import { apiDocs } from "#shared/admin-api-example.ts";
import type { AdminFeatureKey } from "#shared/admin-features.ts";
import type { WriteAccess } from "#shared/rest/field-specs.ts";
import {
  ADMIN_API_ENDPOINTS,
  documented,
  documentedRoutes,
  everyFeature,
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

/** Every object key inside a JSON value, including empty arrays and objects. */
const objectKeys = (value: unknown): string[] => {
  if (Array.isArray(value)) return value.flatMap(objectKeys);
  if (value !== null && typeof value === "object") {
    return Object.entries(value).flatMap(([key, entry]) => [
      key,
      ...objectKeys(entry),
    ]);
  }
  return [];
};

/** Every key that any body of the docs holds, at any depth. */
const keysIn = (
  docs: EndpointDoc[],
  part: "request" | "response",
): Set<string> =>
  new Set(
    docs.flatMap((endpoint) => {
      const body = endpoint[part];
      return body === undefined ? [] : objectKeys(JSON.parse(body));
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
        expect(shownAnywhere(admin, ["public_listings_mode"])).toEqual([]);
        expect(
          documented(admin, "PUT", "/api/admin/site-pages/listings")
            .description,
        ).not.toContain("category menu links");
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

  it("documents idempotency_key on stock item transitions", () => {
    const keys = documented(
      ADMIN_API_ENDPOINTS,
      "POST",
      "/api/admin/stock-items/:itemId/transition",
    ).fields?.map((row) => row.key);
    expect(keys).toContain("idempotency_key");
  });

  it("hides external source link fields and item-link kinds when their features are off", () => {
    const open = docsWith({});
    const openReviewsGet = documented(open, "GET", "/api/admin/reviews");
    const openReviewsPost = documented(open, "POST", "/api/admin/reviews");
    const openAttendeesPost = documented(open, "POST", "/api/admin/attendees");
    expect(JSON.parse(openReviewsGet.response)).toHaveProperty(
      "external_ids_enabled",
      true,
    );
    expect(openReviewsPost.fields?.map((r) => r.key)).toEqual(
      expect.arrayContaining(["external_id", "external_source_id"]),
    );
    expect(openAttendeesPost.fields?.map((r) => r.key)).toEqual(
      expect.arrayContaining(["external_id", "external_source_id"]),
    );

    const noExternal = docsWith({ off: ["externalSources"] });
    expect(
      JSON.parse(documented(noExternal, "GET", "/api/admin/reviews").response),
    ).not.toHaveProperty("external_ids_enabled");
    for (const path of ["/api/admin/reviews", "/api/admin/attendees"]) {
      const post = documented(noExternal, "POST", path);
      expect(post.fields?.map((r) => r.key)).not.toContain("external_id");
      expect(post.fields?.map((r) => r.key)).not.toContain(
        "external_source_id",
      );
      expect(post.description).not.toContain("external_source_id");
    }

    const noWarehouse = docsWith({ off: ["warehouse"] });
    expect(
      documented(noWarehouse, "GET", "/api/admin/item-links").description,
    ).not.toContain("stock items");

    const noSite = docsWith({ off: ["site"] });
    expect(
      documented(noSite, "GET", "/api/admin/item-links").description,
    ).not.toContain("news posts");
  });

  it("names the owner on all four Terms routes, and keeps editors on Home", () => {
    const descriptions = (name: string) =>
      ADMIN_API_ENDPOINTS.filter(
        ({ path }) => path === `/api/admin/site-pages/${name}`,
      ).map(({ description }) => description);
    expect(descriptions("terms")).toEqual([
      "Read the terms page (owner only)",
      "Update the terms page's content (owner only)",
      "A fixed page cannot be created (owner only)",
      "A fixed page cannot be deleted (owner only)",
    ]);
    expect(descriptions("home")).toContain(
      "Read the home page (owners and editors)",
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
    expect(routesWithout("site")).toEqual(
      documentedRoutes(ADMIN_API_ENDPOINTS).filter(
        (route) =>
          !route.includes("/api/admin/site-pages") ||
          route.endsWith(" /api/admin/site-pages/terms"),
      ),
    );
    expect(routesWithout("externalSources")).toEqual(
      without("/api/admin/external-sources"),
    );
    expect(routesWithout("warehouse")).toEqual(
      documentedRoutes(ADMIN_API_ENDPOINTS).filter(
        (route) =>
          !route.includes("/api/admin/stock-") &&
          !route.includes("/api/admin/warehouse"),
      ),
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
