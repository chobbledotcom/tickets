/**
 * Black-box tests for GET and PUT /api/admin/settings/appearance:
 * owner-only access, partial updates, Bunny Fonts CSP sync, validation, and
 * live HTML / stylesheet rendering.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { AppearanceSettingsResponseSchema } from "#shared/admin-api-settings.ts";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { inProcess } from "#test/blackbox/driver.ts";
import { addListing, openApi } from "#test/blackbox/seed.ts";
import { activityLog, loggedIn } from "#test/blackbox/settings.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestManagerSession } from "#test-utils/session.ts";

const APPEARANCE_PATH = "/api/admin/settings/appearance";
const BUNNY_CSS =
  '@import url("https://fonts.bunny.net/css?family=marcellus:400");\nbody { background: #EAE2D0; }';

const requestWithCookie = (
  method: "GET" | "PUT",
  cookie?: string,
  body?: Record<string, unknown>,
): Promise<Response> =>
  inProcess(
    new Request(`http://localhost${APPEARANCE_PATH}`, {
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      headers: {
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(cookie !== undefined ? { cookie } : {}),
        host: "localhost",
      },
      method,
    }),
  );

describeWithEnv("blackbox > appearance settings API", { db: true }, () => {
  it("reads and updates appearance settings, syncs Bunny Fonts CSP, and enforces owner-only access", async () => {
    const app = await loggedIn();
    const api = await openApi(app, "AppearanceOwner");
    const listing = await addListing(api, {
      max_attendees: 10,
      name: "Folk Night",
    });
    const publicPath = `/ticket/${listing.slug}`;

    // Unauthenticated requests answer 401.
    expect((await requestWithCookie("GET")).status).toBe(401);
    expect(
      (await requestWithCookie("PUT", undefined, { theme: "dark" })).status,
    ).toBe(401);

    // Manager cannot read or update appearance settings (403).
    const managerCookie = await createTestManagerSession();
    expect((await requestWithCookie("GET", managerCookie)).status).toBe(403);
    expect(
      (await requestWithCookie("PUT", managerCookie, { theme: "dark" })).status,
    ).toBe(403);

    // Defaults start clean.
    const initial = await api.get(APPEARANCE_PATH);
    expect(initial.status).toBe(200);
    expect(v.parse(AppearanceSettingsResponseSchema, initial.body)).toEqual({
      appearance: {
        custom_css: "",
        custom_css_bunny_fonts: false,
        site_footer: "",
        theme: "light",
        underline_links: false,
      },
    });

    // Save custom CSS referencing fonts.bunny.net; other fields keep defaults.
    const putCss = await api.put(APPEARANCE_PATH, {
      custom_css: `  ${BUNNY_CSS}  `,
    });
    expect(putCss.status).toBe(200);
    expect(v.parse(AppearanceSettingsResponseSchema, putCss.body)).toEqual({
      appearance: {
        custom_css: BUNNY_CSS,
        custom_css_bunny_fonts: true,
        site_footer: "",
        theme: "light",
        underline_links: false,
      },
    });

    // Public /custom.css serves the saved stylesheet and public CSP allows fonts.bunny.net.
    const cssResp = await inProcess(
      new Request("http://localhost/custom.css", {
        headers: { host: "localhost" },
      }),
    );
    expect(cssResp.status).toBe(200);
    expect(await cssResp.text()).toBe(BUNNY_CSS);

    const publicResp = await inProcess(
      new Request(`http://localhost${publicPath}`, {
        headers: { host: "localhost" },
      }),
    );
    expect(publicResp.status).toBe(200);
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
    expect(v.parse(AppearanceSettingsResponseSchema, putTheme.body)).toEqual({
      appearance: {
        custom_css: BUNNY_CSS,
        custom_css_bunny_fonts: true,
        site_footer: "  Doors **7.30pm**",
        theme: "dark",
        underline_links: true,
      },
    });

    const styledPage = await app.get(publicPath);
    expect(styledPage.status).toBe(200);
    expectIncludesAll(styledPage.html, [
      'data-theme="dark"',
      "data-underline-links",
      '<footer class="site-footer">',
      "<strong>7.30pm</strong>",
    ]);

    // Clearing custom_css removes Bunny Fonts from CSP.
    const cleared = await api.put(APPEARANCE_PATH, { custom_css: "   " });
    expect(cleared.status).toBe(200);
    expect(v.parse(AppearanceSettingsResponseSchema, cleared.body)).toEqual({
      appearance: {
        custom_css: "",
        custom_css_bunny_fonts: false,
        site_footer: "  Doors **7.30pm**",
        theme: "dark",
        underline_links: true,
      },
    });

    const afterClear = await inProcess(
      new Request(`http://localhost${publicPath}`, {
        headers: { host: "localhost" },
      }),
    );
    expect(afterClear.status).toBe(200);
    expect(
      afterClear.headers.get("content-security-policy") ?? "",
    ).not.toContain("https://fonts.bunny.net");

    // Activity log records the change.
    expect(await activityLog(app)).toContain("Appearance settings updated");
  });

  it("refuses invalid types, unknown themes, and over-length text", async () => {
    const app = await loggedIn();
    const api = await openApi(app, "AppearanceValidate");

    for (const badBody of [
      { theme: "sepia" },
      { underline_links: "yes" },
      { custom_css: 42 },
      { site_footer: true },
      { custom_css: "a".repeat(MAX_TEXTAREA_LENGTH + 1) },
      { site_footer: "b".repeat(MAX_TEXTAREA_LENGTH + 1) },
    ]) {
      const response = await api.put(APPEARANCE_PATH, badBody);
      expect(response.status).toBe(400);
    }

    // None of the refused writes changed the stored settings.
    const afterBad = await api.get(APPEARANCE_PATH);
    expect(v.parse(AppearanceSettingsResponseSchema, afterBad.body)).toEqual({
      appearance: {
        custom_css: "",
        custom_css_bunny_fonts: false,
        site_footer: "",
        theme: "light",
        underline_links: false,
      },
    });
  });
});
