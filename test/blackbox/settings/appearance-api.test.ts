/**
 * Black-box tests for GET and PUT /api/admin/settings/appearance:
 * owner-only access, partial updates, Bunny Fonts CSP sync, response headers,
 * cache-busting, boundary validation, and live HTML / stylesheet rendering.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { ADMIN_API_RESOURCES } from "#shared/admin-api/resources.ts";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { createSessionApi } from "#test/blackbox/api.ts";
import { inProcess } from "#test/blackbox/driver.ts";
import { addListing, openApi } from "#test/blackbox/seed.ts";
import { activityLog, loggedIn } from "#test/blackbox/settings.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createTestEditorSession,
  createTestManagerSession,
  loginAsAdmin,
} from "#test-utils/session.ts";

const APPEARANCE_PATH = "/api/admin/settings/appearance";
const AppearanceResponseSchema =
  ADMIN_API_RESOURCES.settings.custom.appearance.responseSchema;
type Appearance = v.InferOutput<typeof AppearanceResponseSchema>["appearance"];

const DEFAULT_APPEARANCE: Appearance = {
  custom_css: "",
  custom_css_bunny_fonts: false,
  site_footer: "",
  theme: "light",
  underline_links: false,
};

const BUNNY_CSS =
  '@import url("https://fonts.bunny.net/css?family=marcellus:400");\nbody { background: #EAE2D0; }';

const expectAppearance = (
  body: unknown,
  overrides: Partial<Appearance> = {},
): void => {
  expect(v.parse(AppearanceResponseSchema, body)).toEqual({
    appearance: { ...DEFAULT_APPEARANCE, ...overrides },
  });
};

const jsonRequest = (
  method: "GET" | "PUT",
  opts: {
    body?: Record<string, unknown>;
    cookie?: string;
    csrfToken?: string;
  } = {},
): Promise<Response> =>
  inProcess(
    new Request(`http://localhost${APPEARANCE_PATH}`, {
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
      headers: {
        ...(opts.body !== undefined
          ? { "content-type": "application/json" }
          : {}),
        ...(opts.cookie !== undefined ? { cookie: opts.cookie } : {}),
        ...(opts.csrfToken !== undefined
          ? { "x-csrf-token": opts.csrfToken }
          : {}),
        host: "localhost",
      },
      method,
    }),
  );

const expectNotCached = (response: Response): void => {
  expect([
    response.headers.get("cache-control"),
    response.headers.get("cdn-cache-control"),
  ]).toEqual(["private, no-store", "no-store"]);
};

const customCssVersion = (html: string): number => {
  const match = html.match(/\/custom\.css\?v=(\d+)/);
  if (!match) throw new Error("Missing /custom.css?v= link in HTML");
  return Number(match[1]);
};

describeWithEnv("blackbox > appearance settings API", { db: true }, () => {
  it("enforces owner-only access on valid requests and lets owners read and write", async () => {
    const app = await loggedIn();
    const { cookie: ownerCookie, csrfToken: ownerCsrf } = await loginAsAdmin();
    const managerCookie = await createTestManagerSession();
    const { cookie: editorCookie } = await createTestEditorSession();

    // Unauthenticated requests answer 401.
    const anonymousGet = await jsonRequest("GET");
    expect(anonymousGet.status).toBe(401);
    expectNotCached(anonymousGet);
    expect((await jsonRequest("PUT", { body: { theme: "dark" } })).status).toBe(
      401,
    );

    // Valid manager and editor sessions with a real signed CSRF token hit the role gate (403 Forbidden).
    for (const cookie of [managerCookie, editorCookie]) {
      const roleApi = createSessionApi(inProcess, cookie, ownerCsrf);
      expect(await roleApi.get(APPEARANCE_PATH)).toEqual({
        body: { error: "Forbidden" },
        status: 403,
      });
      expect(await roleApi.put(APPEARANCE_PATH, { theme: "dark" })).toEqual({
        body: { error: "Forbidden" },
        status: 403,
      });
    }

    // The same request shape succeeds for an owner session with valid CSRF.
    const ownerGet = await jsonRequest("GET", { cookie: ownerCookie });
    expect(ownerGet.status).toBe(200);
    expect(ownerGet.headers.get("content-type")).toContain("application/json");
    expectNotCached(ownerGet);
    expectAppearance(await ownerGet.json());

    const ownerPut = await jsonRequest("PUT", {
      body: { theme: "dark" },
      cookie: ownerCookie,
      csrfToken: ownerCsrf,
    });
    expect(ownerPut.status).toBe(200);
    expect(ownerPut.headers.get("content-type")).toContain("application/json");
    expectNotCached(ownerPut);
    expectAppearance(await ownerPut.json(), { theme: "dark" });

    expect(await activityLog(app)).toContain("Appearance settings updated");
  });

  it("updates appearance settings, syncs Bunny Fonts CSP, busts stylesheet cache, and skips no-op writes", async () => {
    const app = await loggedIn();
    const api = await openApi(app, "AppearanceOwner");
    const listing = await addListing(api, {
      max_attendees: 10,
      name: "Folk Night",
    });
    const publicPath = `/ticket/${listing.slug}`;

    // Empty body writes nothing and logs no activity; read-only keys are rejected.
    const noop = await api.put(APPEARANCE_PATH, {});
    expect(noop.status).toBe(200);
    expectAppearance(noop.body);
    const rejected = await api.put(APPEARANCE_PATH, {
      custom_css_bunny_fonts: true,
    });
    expect(rejected.status).toBe(400);
    expect(await activityLog(app)).not.toContain("Appearance settings updated");

    const versionBefore = customCssVersion((await app.get(publicPath)).html);

    // Save custom CSS referencing fonts.bunny.net; omitted fields keep defaults.
    const putCss = await api.put(APPEARANCE_PATH, {
      custom_css: `  ${BUNNY_CSS}  `,
    });
    expect(putCss.status).toBe(200);
    expectAppearance(putCss.body, {
      custom_css: BUNNY_CSS,
      custom_css_bunny_fonts: true,
    });

    // Public /custom.css serves the stylesheet with CSS content type, and CSP allows fonts.bunny.net.
    const cssResp = await inProcess(
      new Request("http://localhost/custom.css", {
        headers: { host: "localhost" },
      }),
    );
    expect(cssResp.status).toBe(200);
    expect(cssResp.headers.get("content-type")).toBe("text/css; charset=utf-8");
    expect(await cssResp.text()).toBe(BUNNY_CSS);

    const publicResp = await inProcess(
      new Request(`http://localhost${publicPath}`, {
        headers: { host: "localhost" },
      }),
    );
    expect(publicResp.status).toBe(200);
    const versionAfter = customCssVersion(await publicResp.text());
    expect(versionAfter).toBeGreaterThan(versionBefore);
    const cspWithFonts =
      publicResp.headers.get("content-security-policy") ?? "";
    expectIncludesAll(cspWithFonts, [
      "style-src 'self' https://fonts.bunny.net",
      "font-src 'self' https://fonts.bunny.net",
    ]);

    // Update theme, underline_links, and site_footer; custom_css stays intact.
    const putTheme = await api.put(APPEARANCE_PATH, {
      site_footer: "\n  Doors **7.30pm**  \n",
      theme: "dark",
      underline_links: true,
    });
    expect(putTheme.status).toBe(200);
    expectAppearance(putTheme.body, {
      custom_css: BUNNY_CSS,
      custom_css_bunny_fonts: true,
      site_footer: "  Doors **7.30pm**",
      theme: "dark",
      underline_links: true,
    });

    const styledPage = await app.get(publicPath);
    expect(styledPage.status).toBe(200);
    expectIncludesAll(styledPage.html, [
      'data-theme="dark"',
      "data-underline-links",
      '<footer class="site-footer">',
      "<strong>7.30pm</strong>",
    ]);

    // Explicit clears remove custom_css (and Bunny Fonts CSP) and site_footer.
    const cleared = await api.put(APPEARANCE_PATH, {
      custom_css: "   ",
      site_footer: "",
    });
    expect(cleared.status).toBe(200);
    expectAppearance(cleared.body, { theme: "dark", underline_links: true });

    const afterClear = await inProcess(
      new Request(`http://localhost${publicPath}`, {
        headers: { host: "localhost" },
      }),
    );
    expect(afterClear.status).toBe(200);
    expect(
      afterClear.headers.get("content-security-policy") ?? "",
    ).not.toContain("https://fonts.bunny.net");
    expect(await afterClear.text()).not.toContain(
      '<footer class="site-footer">',
    );

    expect(await activityLog(app)).toContain("Appearance settings updated");
  });

  it("enforces type, picklist, and exact length boundaries", async () => {
    const app = await loggedIn();
    const api = await openApi(app, "AppearanceValidate");

    const invalidCases: readonly [Record<string, unknown>, string][] = [
      [{ theme: "sepia" }, "theme must be light or dark"],
      [{ underline_links: "yes" }, "underline_links must be a boolean"],
      [{ custom_css: 42 }, "custom_css must be a string"],
      [{ site_footer: true }, "site_footer must be a string"],
      [
        { custom_css: "a".repeat(MAX_TEXTAREA_LENGTH + 1) },
        `custom_css must be ${MAX_TEXTAREA_LENGTH} characters or fewer`,
      ],
      [
        { site_footer: "b".repeat(MAX_TEXTAREA_LENGTH + 1) },
        `site_footer must be ${MAX_TEXTAREA_LENGTH} characters or fewer`,
      ],
    ];

    for (const [badBody, expectedError] of invalidCases) {
      const response = await api.put(APPEARANCE_PATH, badBody);
      expect(response.status).toBe(400);
      expect(response.body).toEqual({ error: expectedError });
    }

    // Refused writes left the stored settings and activity log untouched.
    const afterBad = await api.get(APPEARANCE_PATH);
    expectAppearance(afterBad.body);
    expect(await activityLog(app)).not.toContain("Appearance settings updated");

    // Exact maximum length succeeds for both text fields.
    const maxCss = "a".repeat(MAX_TEXTAREA_LENGTH);
    const maxFooter = "b".repeat(MAX_TEXTAREA_LENGTH);
    const atLimit = await api.put(APPEARANCE_PATH, {
      custom_css: maxCss,
      site_footer: maxFooter,
    });
    expect(atLimit.status).toBe(200);
    expectAppearance(atLimit.body, {
      custom_css: maxCss,
      site_footer: maxFooter,
    });
  });
});
