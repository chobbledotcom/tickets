/**
 * Admin JSON API contract sweep driven by `ADMIN_API_RESOURCES`:
 * - Every list-serving resource matches its `listSchema` empty and seeded,
 *   over both Bearer API key and cookie+CSRF browser session auth.
 * - Every get-serving resource matches its `singleSchema` over both auth modes.
 * - Cookie+CSRF browser sessions perform full write round-trips and refuse
 *   missing/invalid CSRF tokens with 403.
 * - Every unserved standard verb (when not shadowed by a custom route) answers 404.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import {
  ADMIN_API_RESOURCES,
  type AdminApiResource,
  type AdminApiResourceName,
  type AdminApiServes,
  adminApiServes,
} from "#shared/admin-api/resources.ts";
import { serviceExamples } from "#shared/admin-api-example/service-fixtures.ts";
import { declaredRoutes } from "#test/blackbox/admin-api/routes.ts";
import {
  type Api,
  createSessionApi,
  expectApiDeleteOk,
  expectJson,
} from "#test/blackbox/api.ts";
import { expectRefusedApiWrites } from "#test/blackbox/record-pages.ts";
import {
  addGroup,
  addListing,
  createdId,
  openShop,
  uploadImage,
} from "#test/blackbox/seed.ts";
import { openSessionApi } from "#test/blackbox/settings.ts";
import { seedAllSubjects } from "#test/blackbox/shop-subjects.ts";
import { describeWithEnv } from "#test-utils/db.ts";

/** Resource names in `ADMIN_API_RESOURCES` that serve single-record GET. */
type GettableResourceName = {
  [K in AdminApiResourceName]: (typeof ADMIN_API_RESOURCES)[K] extends {
    serves: infer S;
  }
    ? S extends { get: true }
      ? K
      : never
    : K;
}[AdminApiResourceName];

const RESOURCES = Object.entries(ADMIN_API_RESOURCES) as [
  AdminApiResourceName,
  AdminApiResource,
][];

/** Every declared `(method, pattern)` pair, used to skip custom overrides when
 * probing unserved standard verbs. */
const DECLARED_KEYS = new Set(
  declaredRoutes.map((route) => `${route.method} ${route.pattern}`),
);

/** Assert a GET answer returns 200 and parses cleanly under `schema`. */
const assertSchemaGet = async (
  client: Api,
  path: string,
  schema: v.GenericSchema,
  label: string,
): Promise<void> => {
  const answer = await client.get(path);
  expect(answer.status, `${label}: GET ${path}`).toBe(200);
  v.parse(schema, answer.body);
};

const LIST_RESOURCES = RESOURCES.filter(
  ([, entry]) =>
    adminApiServes(entry, "list") && entry.listSchema !== undefined,
);

const GET_RESOURCES = RESOURCES.filter(([, entry]) =>
  adminApiServes(entry, "get"),
);

/** Verify every list-serving resource matches its listSchema over each client. */
const expectListContracts = async (
  clients: readonly [string, Api][],
  phase: "empty" | "seeded",
): Promise<void> => {
  for (const [name, entry] of LIST_RESOURCES) {
    for (const [mode, client] of clients) {
      const answer = await client.get(`/api/admin/${entry.path}`);
      expect(answer.status, `${phase} ${mode} ${name} list`).toBe(200);
      const parsed = v.parse(entry.listSchema!, answer.body) as Record<
        string,
        unknown
      >;
      if (phase === "seeded") {
        // Seeded list must contain at least one row so RowSchema is exercised on real data.
        const hasRow = Object.values(parsed).some(
          (val) => Array.isArray(val) && val.length > 0,
        );
        expect(hasRow, `seeded ${mode} ${name} list has rows`).toBe(true);
      }
    }
  }
};

/** Verify every get-serving resource matches its singleSchema over each client. */
const expectSingleContracts = async (
  clients: readonly [string, Api][],
  seededIds: Record<GettableResourceName, number>,
): Promise<void> => {
  for (const [name, entry] of GET_RESOURCES) {
    const id = seededIds[name as GettableResourceName];
    for (const [mode, client] of clients) {
      await assertSchemaGet(
        client,
        `/api/admin/${entry.path}/${id}`,
        entry.singleSchema,
        `seeded ${mode} ${name} get`,
      );
    }
  }
};

const VERB_PROBES: readonly [
  keyof AdminApiServes,
  "DELETE" | "GET" | "POST" | "PUT",
  (base: string) => string,
  (base: string) => string,
][] = [
  ["list", "GET", (b) => b, (b) => b],
  ["get", "GET", (b) => `${b}/1`, (b) => `${b}/:id`],
  ["create", "POST", (b) => b, (b) => b],
  ["update", "PUT", (b) => `${b}/1`, (b) => `${b}/:id`],
  ["delete", "DELETE", (b) => `${b}/1`, (b) => `${b}/:id`],
];

const isOverriddenPattern = (
  method: string,
  base: string,
  pattern: string,
): boolean =>
  DECLARED_KEYS.has(`${method} ${pattern}`) ||
  [...DECLARED_KEYS].some(
    (key) =>
      key.startsWith(`${method} ${base}/:`) &&
      pattern.endsWith("/:id") &&
      key.split("/").length === pattern.split("/").length,
  );

/** Verify every unserved, non-overridden standard verb returns 404. */
const expectUnservedVerbs = async (api: Api): Promise<void> => {
  for (const [name, entry] of RESOURCES) {
    const base = `/api/admin/${entry.path}`;
    const unserved = VERB_PROBES.filter(
      ([verb, method, , patternOf]) =>
        !adminApiServes(entry, verb) &&
        !isOverriddenPattern(method, base, patternOf(base)),
    );
    for (const [, method, pathOf] of unserved) {
      const target = pathOf(base);
      const status = await api.statusOf(
        method,
        target,
        method === "GET" ? undefined : {},
      );
      expect(status, `${name}: unserved ${method} ${target}`).toBe(404);
    }
  }
};

describeWithEnv(
  "blackbox > admin API contracts",
  { db: true, storage: "local" },
  () => {
    it("matches listSchema and singleSchema across every ADMIN_API_RESOURCES entry over Bearer and session auth", async () => {
      const shop = await openShop();
      const { api, app } = shop;
      const clients: readonly [string, Api][] = [
        ["bearer", api],
        ["session", await openSessionApi(app)],
      ];

      await expectListContracts(clients, "empty");

      const s = await seedAllSubjects(shop);
      const img = await uploadImage(api, "Contract Pic");
      const [linked] = serviceExamples(s.listing.id);
      const seededIds: Record<GettableResourceName, number> = {
        "attendee-statuses": s.statusId,
        attributes: s.attributeId,
        categories: s.categoryId,
        "external-sources": s.sourceId,
        groups: s.groupId,
        holidays: s.holidayId,
        images: img.id,
        listings: s.listing.id,
        questions: s.questionId,
        reviews: s.reviewId,
        "service-events": await createdId(
          api,
          "/api/admin/service-events",
          "event",
          linked.event,
        ),
        "site-pages": s.pageId,
        "stock-items": s.stockItemId,
        "stock-locations": s.stockLocationId,
        "stock-pools": s.stockPoolId,
      };

      await expectListContracts(clients, "seeded");
      await expectSingleContracts(clients, seededIds);
      await expectUnservedVerbs(api);
    });

    it("names invalid listing fields on create and update", async () => {
      const { api } = await openShop();
      const path = "/api/admin/listings";
      const body = { max_attendees: 10, name: "Workshop" };
      const cases = [
        [{ fields: ["email"] }, "fields has an invalid value"],
        [{ date: 123 }, "date must be a UTC instant of a real calendar day"],
        [
          { closes_at: false },
          "closes_at must be a UTC instant of a real calendar day",
        ],
        [
          { recurring_interval: "fortnight" },
          "recurring_interval has an invalid value",
        ],
        [
          { date: "2026-02-31T00:00:00Z" },
          "date must be a UTC instant of a real calendar day",
        ],
        [{ months_per_unit: 25 }, "months_per_unit has an invalid value"],
        [
          { initial_site_months: 121 },
          "initial_site_months has an invalid value",
        ],
      ] as const;
      await expectRefusedApiWrites(
        api,
        "POST",
        path,
        cases.map(([fields, error]) => [{ ...body, ...fields }, error]),
        path,
      );
      const created = await api.post(path, { ...body, date: null });
      expect(created.status).toBe(201);
      const listing = (created.body as { listing: { id: number } }).listing;
      const edit = `${path}/${listing.id}`;
      await expectRefusedApiWrites(api, "PUT", edit, cases, edit);
      const unknown = await api.post(path, { ...body, surprise_key: true });
      expect(unknown.status).toBe(400);
      const sitePage = await api.post("/api/admin/site-pages", {
        name: "Page",
        slug: "valid-page",
      });
      const pageId = (sitePage.body as { page: { id: number } }).page.id;
      const badParent = await api.put(`/api/admin/site-pages/${pageId}`, {
        parent: 0,
      });
      expect(badParent.status).toBe(400);
      const badStatus = await api.post("/api/admin/attendees", {
        lines: [{ listingId: listing.id, quantity: 1 }],
        name: "Test",
        status: "   ",
      });
      expect(badStatus.status).toBe(400);
      const badToken = await api.post("/api/admin/attendees", {
        lines: [{ listingId: listing.id, quantity: 1 }],
        name: "Test",
        ticketToken: "   ",
      });
      expect(badToken.status).toBe(400);
      const badAdjustment = await api.post("/api/admin/attendees", {
        adjustments: [{ amount: 100, description: "   " }],
        lines: [{ listingId: listing.id, quantity: 1 }],
        name: "Test",
      });
      expect(badAdjustment.status).toBe(400);
    });

    it("keeps group and listing links usable after slug edits", async () => {
      const { api, app } = await openShop();
      const groupId = await addGroup(api, "Workshops");
      const listing = await addListing(api, {
        group_ids: [groupId],
        max_attendees: 10,
        name: "Pottery",
      });

      for (const [kind, id] of [
        ["group", groupId],
        ["listing", listing.id],
      ] as const) {
        const path = `/api/admin/${kind}s/${id}`;
        const edited = await api.put(path, { slug: `  New  ${kind}  ` });
        expect(edited.status).toBe(200);
        const slug = `new-${kind}`;
        expect(edited.body).toMatchObject({ [kind]: { slug } });
        await expectRefusedApiWrites(
          api,
          "PUT",
          path,
          [
            [{ slug: "  " }, "Slug is required"],
            [{ slug: 42 }, "slug must be a string"],
            [
              { slug: "bad/slug" },
              "Slug must be lowercase letters and numbers separated by single hyphens or underscores",
            ],
          ],
          path,
        );
        const renamed = await api.put(path, { name: `New ${kind}` });
        expect(renamed.status).toBe(200);
        expect(renamed.body).toMatchObject({ [kind]: { slug } });
        expect((await app.get(`/ticket/${slug}`)).status).toBe(200);
      }
    });

    it("supports cookie+CSRF session writes and rejects bad CSRF tokens with 403", async () => {
      const { app } = await openShop();
      const sessionApi = await openSessionApi(app);

      // Full write round-trip over cookie + CSRF session auth.
      const created = expectJson(
        await sessionApi.post("/api/admin/holidays", {
          end_date: "2031-01-02",
          name: "Session Break",
          start_date: "2031-01-01",
        }),
        201,
        ADMIN_API_RESOURCES.holidays.singleSchema,
      ) as { holiday: { id: number; name: string } };
      expect(created.holiday.name).toBe("Session Break");

      const updated = expectJson(
        await sessionApi.put(`/api/admin/holidays/${created.holiday.id}`, {
          name: "Session Renamed",
        }),
        200,
        ADMIN_API_RESOURCES.holidays.singleSchema,
      ) as { holiday: { name: string } };
      expect(updated.holiday.name).toBe("Session Renamed");

      await expectApiDeleteOk(
        sessionApi,
        `/api/admin/holidays/${created.holiday.id}`,
        "Session Renamed",
      );

      // Both missing and invalid CSRF tokens are refused with 403 and persist nothing.
      const badClients: readonly [string, Api][] = [
        ["missing", createSessionApi(app.target, app.cookieHeader())],
        [
          "wrong",
          createSessionApi(app.target, app.cookieHeader(), "wrong-csrf-token"),
        ],
      ];
      for (const [label, client] of badClients) {
        const refused = await client.post("/api/admin/holidays", {
          end_date: "2031-01-02",
          name: `Blocked ${label}`,
          start_date: "2031-01-01",
        });
        expect(refused.status, `${label} CSRF status`).toBe(403);
        expect(refused.body, `${label} CSRF body`).toMatchObject({
          error: expect.any(String),
        });
      }
      expect(
        expectJson(
          await sessionApi.get("/api/admin/holidays"),
          200,
          ADMIN_API_RESOURCES.holidays.listSchema!,
        ),
      ).toEqual({ holidays: [] });
    });
  },
);
