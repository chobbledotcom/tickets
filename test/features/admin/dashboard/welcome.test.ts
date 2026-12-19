import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { execute, queryOne } from "#db/client.ts";
import { settings } from "#db/settings.ts";
import { sql } from "#db/sql.ts";
import { handleRequest } from "#routes";
import { adminDestination, adminPattern } from "#shared/admin-surface.ts";
import { signCsrfToken } from "#shared/csrf.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";
import {
  WELCOME_STEPS,
  type WelcomeStep,
} from "#templates/admin/welcome-banner.tsx";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { mockFormRequest } from "#test-utils/request.ts";
import {
  adminGet,
  createTestEditorSession,
  createTestManagerSession,
  loginAsAdmin,
  testCookie,
  testCsrfToken,
} from "#test-utils/session.ts";
import { enablePublicSite, settingsAsStored } from "#test-utils/settings.ts";

const BANNER_MARK = 'class="welcome-banner"';

/** POST the dismiss form from one session's cookie. */
const postDismiss = (cookie: string, csrfToken: string): Promise<Response> =>
  handleRequest(
    mockFormRequest("/admin/welcome/dismiss", { csrfToken }, cookie),
  );

/** The welcome flag as the site stores it, or null while nothing stored it. */
const storedWelcome = async (): Promise<string | null> => {
  await settingsAsStored();
  const row = await queryOne<{ value: string }>(
    sql`SELECT value FROM settings WHERE key = ${CONFIG_KEYS.WELCOME_ENABLED}`,
  );
  return row?.value ?? null;
};

/** Remove the stored welcome flag, so the store reads as one from before the
 *  flag existed. */
const forgetWelcomeKey = async (): Promise<void> => {
  await execute(
    sql`DELETE FROM settings WHERE key = ${CONFIG_KEYS.WELCOME_ENABLED}`,
  );
};

const stepHref = (step: WelcomeStep): string =>
  "destination" in step ? adminPattern(step.destination) : step.href;

const isStepGated = (step: WelcomeStep): boolean =>
  "destination" in step
    ? (adminDestination(step.destination).features?.length ?? 0) > 0
    : true;

/** The banner's own HTML, cut out of the page. */
const bannerHtml = (html: string): string =>
  html.slice(
    html.indexOf('<section class="welcome-banner"'),
    html.indexOf("</section>") + "</section>".length,
  );

describeWithEnv("admin dashboard welcome", { db: true }, () => {
  it("hides the banner while the settings store holds no welcome key", async () => {
    await forgetWelcomeKey();
    expect(await storedWelcome()).toBeNull();
    const html = await (await adminGet("/admin/")).text();
    assert(!html.includes(BANNER_MARK));
    assertStringIncludes(html, "Add Listing");
  });

  it("keeps the welcome message hidden once the site stores it as off", async () => {
    await settings.setRaw(CONFIG_KEYS.WELCOME_ENABLED, "false");
    const html = await (await adminGet("/admin/")).text();
    assert(!html.includes(BANNER_MARK));
    assertStringIncludes(html, "Add Listing");
  });

  it("shows the owner the welcome steps and the Got it button", async () => {
    // The test store is one the setup ceremony just ran, so the message is on.
    const banner = bannerHtml(await (await adminGet("/admin/")).text());
    expectIncludesAll(banner, [
      "Welcome to your new Chobble Tickets site",
      "Here are the first things to do on your new site.",
    ]);
    // Links gated on the site feature or domain config render as plain text
    // until enabled; the route test below covers them once switched on.
    for (const step of WELCOME_STEPS) {
      if (isStepGated(step)) continue;
      const href = stepHref(step);
      assertStringIncludes(banner, `href="${href}"`, href);
    }
    expectIncludesAll(banner, ["Got it", 'action="/admin/welcome/dismiss"']);
  });

  it("keeps the welcome steps together and only the dismiss button in the form", async () => {
    const banner = bannerHtml(await (await adminGet("/admin/")).text());
    const formStart = banner.indexOf('action="/admin/welcome/dismiss"');
    const proseStart = banner.indexOf('<div class="prose">');
    const headingStart = banner.indexOf("<h2>");
    const introStart = banner.indexOf("Here are the first things to do");
    const stepStart = banner.indexOf("Add a listing");
    const proseEnd = banner.indexOf("</div>", proseStart);
    expect(proseStart).toBeGreaterThanOrEqual(0);
    expect(headingStart).toBeGreaterThan(proseStart);
    expect(introStart).toBeGreaterThan(headingStart);
    expect(stepStart).toBeGreaterThan(introStart);
    expect(proseEnd).toBeGreaterThan(stepStart);
    expect(formStart).toBeGreaterThan(proseEnd);
    expect(banner.slice(formStart, banner.indexOf("</form>"))).toContain(
      "Got it",
    );
  });

  it("shows a manager the dashboard without the welcome message", async () => {
    const cookie = await createTestManagerSession();
    const html = await (await awaitTestRequest("/admin/", { cookie })).text();
    assertStringIncludes(html, "Add Listing");
    assert(!html.includes(BANNER_MARK));
    assert(!html.includes("Got it"));
  });

  it("sends an editor to the listings page without the welcome message", async () => {
    const { cookie } = await createTestEditorSession();
    const landing = await awaitTestRequest("/admin/", { cookie });
    expect(landing.status).toBe(302);
    expect(landing.headers.get("location")).toBe("/admin/listings");
    const html = await (
      await awaitTestRequest("/admin/listings", { cookie })
    ).text();
    assert(!html.includes(BANNER_MARK));
    assert(!html.includes("Got it"));
  });

  it("stores the dismissal for later logins", async () => {
    assertStringIncludes(await (await adminGet("/admin/")).text(), BANNER_MARK);

    const response = await postDismiss(
      await testCookie(),
      await testCsrfToken(),
    );
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toMatch(/^\/admin(\?|$)/);
    expect(await storedWelcome()).toBe("false");

    // A later login is a fresh session over the same stored site state.
    const { cookie } = await loginAsAdmin();
    const htmlAfter = await (
      await awaitTestRequest("/admin/", { cookie })
    ).text();
    assert(!htmlAfter.includes(BANNER_MARK));
  });

  it("refuses the dismissal without a valid CSRF token", async () => {
    const storedBefore = await storedWelcome();
    const response = await postDismiss(await testCookie(), "not-a-token");
    expect(response.status).toBe(403);
    expect(await storedWelcome()).toBe(storedBefore);
  });

  it("refuses the dismissal to a role the route does not declare", async () => {
    const storedBefore = await storedWelcome();
    const cookie = await createTestManagerSession();
    const response = await postDismiss(cookie, await signCsrfToken());
    expect(response.status).toBe(403);
    expect(await storedWelcome()).toBe(storedBefore);
  });

  it("shows the test booking step as plain text while the site is unpublished", async () => {
    const html = await (await adminGet("/admin/")).text();
    assertStringIncludes(
      html,
      "Make a test order and check the money and emails arrive",
    );
    assert(!html.includes('href="/listings"'));
  });

  it("shows the domain step as plain text when domain config is off", async () => {
    const html = await (await adminGet("/admin/")).text();
    assert(!html.includes('href="/admin/settings/domains"'));
  });

  it("hides the welcome banner in read-only mode", async () => {
    using _env = withEnv({ READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" });
    const html = await (await adminGet("/admin/")).text();
    assert(!html.includes(BANNER_MARK));
    assert(!html.includes("Got it"));
  });

  it("points every welcome step at a page the site serves", async () => {
    using _env = withEnv({
      BUNNY_API_KEY: "bunny-key",
      BUNNY_SCRIPT_ID: "script-id",
    });
    await enablePublicSite();
    const banner = bannerHtml(await (await adminGet("/admin/")).text());
    for (const step of WELCOME_STEPS) {
      const href = stepHref(step);
      assertStringIncludes(banner, `href="${href}"`, href);
      const response = await adminGet(href);
      expect(response.status, href).toBe(200);
    }
  });
});
