import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { requireAdminApiOr } from "#features/admin/api-mount.ts";
import {
  ADMIN_API,
  type AuthPolicy,
  authPage,
  pageGuardFor,
  requireDeliveryOr,
  withAuth,
  withSession,
} from "#features/auth/index.ts";
import { t } from "#i18n";
import { currentAdminSurface } from "#shared/admin-surface/context.ts";
import { adminDestinationAt } from "#shared/admin-surface/index.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createTestAgentSession,
  createTestApiKeyToken,
  createTestEditorSession,
  createTestManagerSession,
  requestAsApiKey,
  testCookie,
} from "#test-utils/session.ts";
import { CONTENT_ADMIN_LEVELS } from "#types";

/** A session guard: authenticates, checks role, and either runs the handler
 *  with the session or returns an auth-failure response. */
type Guard = (request: Request, handler: () => Response) => Promise<Response>;

const EVERY_GUARD: Guard[] = [
  pageGuardFor(adminDestinationAt("/admin/backup")),
  pageGuardFor(adminDestinationAt("/admin/calendar")),
  pageGuardFor(adminDestinationAt("/admin/listings")),
  pageGuardFor(adminDestinationAt("/admin/site")),
  requireDeliveryOr,
];

/** A live, authenticated cookie for each admin level. */
const roleCookies = async (): Promise<Record<string, string>> => ({
  agent: (await createTestAgentSession()).cookie,
  editor: (await createTestEditorSession()).cookie,
  manager: await createTestManagerSession(),
  owner: await testCookie(),
});

/** Run the JSON admin API gate. Its handler answers with the admitted role, so
 *  a refusal and an admission can never be mistaken for each other. */
const runAdminApi = (cookie?: string): Promise<Response | null> =>
  requireAdminApiOr(
    new Request("http://localhost/api/admin/x", {
      headers: cookie ? { cookie } : {},
    }),
    (session) => new Response(session.adminLevel),
  );

/** Run a guard and return its response. The handler only fires when the guard
 *  admits the request, and returns 200 only when handed a real session (so a
 *  guard that forwarded `undefined` is caught, not silently accepted). */
const runGuard = (guard: Guard, cookie?: string): Promise<Response> =>
  guard(
    new Request(
      "http://localhost/admin/x",
      cookie ? { headers: { cookie } } : undefined,
    ),
    () => new Response("OK", { status: 200 }),
  );

const runAnyUserPage = (cookie?: string): Promise<Response> =>
  authPage(pageGuardFor(adminDestinationAt("logout")))(
    () => currentAdminSurface().adminLevel,
  )(
    new Request(
      "http://localhost/admin/x",
      cookie ? { headers: { cookie } } : undefined,
    ),
  );

/** Assert a guard admits exactly `allowed` and forbids every other role. Every
 *  cookie is a valid session, so a rejection is a 403 forbidden, never the
 *  not-authenticated redirect. */
const expectAdmits = async (
  guard: Guard,
  cookies: Record<string, string>,
  allowed: string[],
): Promise<void> => {
  for (const [role, cookie] of Object.entries(cookies)) {
    expect((await runGuard(guard, cookie)).status).toBe(
      allowed.includes(role) ? 200 : 403,
    );
  }
};

describeWithEnv("auth authorization matrix", { db: true }, () => {
  it("an owner-declared page guard admits only the owner", async () => {
    await expectAdmits(
      pageGuardFor(adminDestinationAt("/admin/backup")),
      await roleCookies(),
      ["owner"],
    );
  });

  it("a staff-declared page guard admits only staff (owner, manager)", async () => {
    await expectAdmits(
      pageGuardFor(adminDestinationAt("/admin/calendar")),
      await roleCookies(),
      ["owner", "manager"],
    );
  });

  it("a content-declared page guard admits content editors (owner, manager, editor), not agents", async () => {
    await expectAdmits(
      pageGuardFor(adminDestinationAt("/admin/listings")),
      await roleCookies(),
      ["owner", "manager", "editor"],
    );
  });

  it("a site-declared page guard admits site editors (owner, editor), not managers or agents", async () => {
    await expectAdmits(
      pageGuardFor(adminDestinationAt("/admin/site")),
      await roleCookies(),
      ["owner", "editor"],
    );
  });

  it("requireDeliveryOr admits delivery roles (owner, manager, agent), not editors", async () => {
    await expectAdmits(requireDeliveryOr, await roleCookies(), [
      "owner",
      "manager",
      "agent",
    ]);
  });

  it("the logout authPage guard renders for every authenticated role", async () => {
    for (const [role, cookie] of Object.entries(await roleCookies())) {
      const response = await runAnyUserPage(cookie);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe(role);
    }
  });

  it("the logout authPage guard redirects an unauthenticated request", async () => {
    const response = await runAnyUserPage();
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/admin");
  });

  it("every guard redirects an unauthenticated request instead of running the handler", async () => {
    for (const guard of EVERY_GUARD) {
      const response = await runGuard(guard); // no cookie
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe("/admin");
    }
  });

  // The /api/admin mount gate authenticates only: each route's own policy
  // decides the role (pinned per verb by the api-*.test.ts suites), so the
  // mount can never veto what a route's declared policy admits.
  it("the admin API mount admits every admin level and hands the session through", async () => {
    const cookies = await roleCookies();
    for (const [role, cookie] of Object.entries(cookies)) {
      const response = await runAdminApi(cookie);
      expect(response?.status).toBe(200);
      expect(await response?.text()).toBe(role);
    }
  });

  it("the admin API mount refuses a request with no session at all", async () => {
    const response = await runAdminApi();

    expect(response?.status).toBe(401);
  });

  it("withSession runs the handler with the session, or the fallback when absent", async () => {
    const cookie = await testCookie();
    const authed = await withSession(
      new Request("http://localhost/admin/x", { headers: { cookie } }),
      (session) => new Response(session.adminLevel),
      () => new Response("no-session"),
    );
    expect(await authed.text()).toBe("owner");

    const anonymous = await withSession(
      new Request("http://localhost/admin/x"),
      () => new Response("session"),
      () => new Response("no-session"),
    );
    expect(await anonymous.text()).toBe("no-session");
  });

  it("an owner-only form gate gives a non-owner the owner-account body", async () => {
    const response = await postThroughWithAuth(
      await createTestEditorSession(),
      { body: "form", roles: ["owner"] },
    );
    expect(response.status).toBe(403);
    assertStringIncludes(await response.text(), t("auth.forbidden_owner_only"));
  });

  it("an owner-only session gate gives a non-owner the owner-account body", async () => {
    const response = await pageGuardFor(adminDestinationAt("/admin/backup"))(
      new Request("http://localhost/admin/x", {
        headers: { cookie: (await createTestEditorSession()).cookie },
      }),
      () => new Response(currentAdminSurface().adminLevel),
    );
    expect(response.status).toBe(403);
    assertStringIncludes(await response.text(), t("auth.forbidden_owner_only"));
  });

  it("a multi-role form gate gives a non-owner the generic role body", async () => {
    const response = await postThroughWithAuth(
      await createTestEditorSession(),
      { body: "form", roles: ["owner", "manager"] },
    );
    expect(response.status).toBe(403);
    expect(await response.text()).toBe(t("auth.forbidden_role"));
  });

  it("an owner-only api gate keeps the generic json refusal body", async () => {
    const response = await postThroughWithAuth(await createTestAgentSession(), {
      body: "json",
      roles: ["owner"],
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "Forbidden" });
  });
});

/** Post a bodyless form/json request through the withAuth pipeline, so the
 *  role refusal — which fires before CSRF parsing — carries the gate's
 *  audience into the body. */
const postThroughWithAuth = async (
  session: { cookie: string },
  policy: AuthPolicy<"form" | "json">,
): Promise<Response> => {
  const json = policy.body === "json";
  return withAuth(
    new Request("http://localhost/admin/x", {
      body: json ? "{}" : new URLSearchParams(),
      headers: {
        cookie: session.cookie,
        ...(json ? { "content-type": "application/json" } : {}),
      },
      method: "POST",
    }),
    policy,
    () => new Response("OK"),
  );
};

const contentApi: AuthPolicy<"json"> = {
  allowApiKey: true,
  body: "json",
  roles: CONTENT_ADMIN_LEVELS,
};

const ownerApi: AuthPolicy<"json"> = {
  allowApiKey: true,
  body: "json",
  role: "owner",
};

describeWithEnv("which JSON policies accept a key", { db: true }, () => {
  const answerRole = (policy: typeof ADMIN_API) => async (request: Request) =>
    await withAuth(request, policy, () =>
      Promise.resolve(new Response(currentAdminSurface().adminLevel)),
    );

  for (const [name, policy] of [
    ["admin API", ADMIN_API],
    ["owner API", ownerApi],
    ["content API", contentApi],
  ] as const) {
    it(`the ${name} does`, async () => {
      const apiKey = await createTestApiKeyToken();

      const response = await answerRole(policy)(
        requestAsApiKey("/api/admin/x", apiKey),
      );

      expect(response.status).toBe(200);
      expect(await response.text()).toBe("owner");
    });
  }
});
