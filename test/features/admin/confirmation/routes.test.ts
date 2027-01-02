/**
 * Typed-name confirmation routes: the GET/POST pair that renders a
 * confirmation page and performs the confirmed action. The integration suite
 * drives the same machinery through real routes; this mirror is what the
 * mutation gate runs against.
 */

import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  type ConfirmedHandlerConfig,
  createConfirmedHandlers,
  createVerifiedFormRoute,
} from "#features/admin/confirmation.ts";
import { setFlashContext } from "#shared/flash/context.ts";
import { FormParams } from "#shared/forms/data.ts";
import { setCachedSession } from "#shared/session/context.ts";
import { expectFlash } from "#test-utils/assertions/redirect.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { mockFormRequest, mockRequest } from "#test-utils/request.ts";
import { withRequestContext } from "#test-utils/request-context.ts";
import {
  createTestManagerSession,
  testCookie,
  testCsrfToken,
} from "#test-utils/session.ts";

describeWithEnv("typed-name confirmation", { db: true }, () => {
  describe("createVerifiedFormRoute", () => {
    const buildRoute = (
      onConfirm: (args: unknown) => Promise<Response> = () =>
        Promise.resolve(new Response("done")),
    ) =>
      createVerifiedFormRoute<{ slug: string }, { slug: string }>({
        auth: { body: "form", role: "owner" },
        identifier: (_context, params) => `Name ${params.slug}`,
        identifierLabel: "Name",
        mismatchRedirect: (_context, params) => `/admin/away/${params.slug}`,
        onConfirm,
      });

    it("redirects when the typed name differs", async () => {
      const cookie = await testCookie();
      const csrfToken = await testCsrfToken();
      const route = buildRoute();

      const response = await route(
        mockFormRequest(
          "/admin/verified/a",
          { confirmIdentifier: "Wrong", csrfToken },
          cookie,
        ),
        { slug: "a" },
      );

      expect(response.status).toBe(302);
      assertStringIncludes(
        response.headers.get("location") ?? "",
        "/admin/away/a",
      );
      expectFlash(
        response,
        expect.stringContaining("Name does not match"),
        false,
      );
    });

    it("performs the confirmed action when the typed name matches", async () => {
      const cookie = await testCookie();
      const csrfToken = await testCsrfToken();
      const route = buildRoute();

      const response = await route(
        mockFormRequest(
          "/admin/verified/b",
          { confirmIdentifier: "Name b", csrfToken },
          cookie,
        ),
        { slug: "b" },
      );

      expect(await response.text()).toBe("done");
    });
  });

  describe("createConfirmedHandlers", () => {
    const defaults: ConfirmedHandlerConfig<{ name: string }> = {
      entityPart: () => ({ reads: [], rows: () => ({ name: "Alpha" }) }),
      identifier: (model) => Promise.resolve(model.name),
      identifierLabel: "Name",
      onConfirm: () => Promise.resolve(),
      // An owner-only declared write: the default shorthand resolves to its
      // audience, so an owner session gets through and a manager is refused.
      path: "/admin/holidays/:id/delete",
      render: (_model, _session, error) =>
        Promise.resolve(`page${error ? `:${error}` : ""}`),
      successMessage: "deleted",
      successRedirect: "/admin/test",
    };

    const build = (
      overrides: Partial<ConfirmedHandlerConfig<{ name: string }>> = {},
    ) =>
      createConfirmedHandlers<{ name: string }>({
        ...defaults,
        ...overrides,
      });

    it("shows the confirmation page on GET", async () => {
      const cookie = await testCookie();

      const response = await build().get(
        mockRequest("/admin/test/1/delete", { headers: { cookie } }),
        1,
      );

      expect(await response.text()).toBe("page");
    });

    it("renders a guard's error into the confirmation page", async () => {
      const cookie = await testCookie();

      const response = await build({
        guardError: () => Promise.resolve("the model is guarded"),
      }).get(mockRequest("/admin/test/1/delete", { headers: { cookie } }), 1);

      expect(await response.text()).toBe("page:the model is guarded");
    });

    it("keeps a flash error ahead of a guard's error on GET", async () => {
      const cookie = await testCookie();

      const response = await withRequestContext(async () => {
        setFlashContext({ error: "flash from the blocked POST" });
        return build({ guardError: () => Promise.resolve("guard") }).get(
          mockRequest("/admin/test/1/delete", { headers: { cookie } }),
          1,
        );
      });

      expect(await response.text()).toBe("page:flash from the blocked POST");
    });

    it("keeps an empty flash error over the guard on GET", async () => {
      const cookie = await testCookie();

      const response = await withRequestContext(async () => {
        setFlashContext({ error: "" });
        return build({
          guardError: () => Promise.resolve("guard"),
          render: (_model, _session, error) =>
            Promise.resolve(
              `page<${
                error === undefined ? "none" : error === "" ? "empty" : error
              }>`,
            ),
        }).get(mockRequest("/admin/test/1/delete", { headers: { cookie } }), 1);
      });

      expect(await response.text()).toBe("page<empty>");
    });

    it("drops the action suffix when the action label is empty", async () => {
      const cookie = await testCookie();
      const csrfToken = await testCsrfToken();

      const response = await withRequestContext(() =>
        build({
          actionLabel: "",
        }).post(
          mockFormRequest(
            "/admin/test/1/delete",
            { confirmIdentifier: "Wrong", csrfToken },
            cookie,
          ),
          1,
        ),
      );

      expectFlash(
        response,
        "Name does not match. Please type the exact name to confirm.",
        false,
      );
    });

    it("blocks a guarded action on POST with a redirect back", async () => {
      const cookie = await testCookie();
      const csrfToken = await testCsrfToken();

      const response = await withRequestContext(() =>
        build({
          guardError: () => Promise.resolve("cannot delete"),
        }).post(
          mockFormRequest(
            "/admin/test/1/delete",
            { confirmIdentifier: "Alpha", csrfToken },
            cookie,
          ),
          1,
        ),
      );

      expect(response.status).toBe(302);
      expectFlash(response, "cannot delete", false);
    });

    it("redirects back when the typed name differs", async () => {
      const cookie = await testCookie();
      const csrfToken = await testCsrfToken();

      const response = await withRequestContext(() =>
        build().post(
          mockFormRequest(
            "/admin/test/1/delete",
            { confirmIdentifier: "Wrong", csrfToken },
            cookie,
          ),
          1,
        ),
      );

      expect(response.status).toBe(302);
      assertStringIncludes(
        response.headers.get("location") ?? "",
        "/admin/holidays/1/delete",
      );
      expectFlash(
        response,
        "Name does not match. Please type the exact name to confirm deletion.",
        false,
      );
    });

    it("redirects with the success message after the action", async () => {
      const cookie = await testCookie();
      const csrfToken = await testCsrfToken();

      const response = await withRequestContext(() =>
        build().post(
          mockFormRequest(
            "/admin/test/1/delete",
            { confirmIdentifier: "Alpha", csrfToken },
            cookie,
          ),
          1,
        ),
      );

      expect(response.status).toBe(302);
      assertStringIncludes(
        response.headers.get("location") ?? "",
        "/admin/test",
      );
      expectFlash(response, "deleted");
    });

    it("keeps the response the action itself gave", async () => {
      const cookie = await testCookie();
      const csrfToken = await testCsrfToken();

      const response = await withRequestContext(() =>
        build({
          onConfirm: () =>
            Promise.resolve(new Response("stayed", { status: 200 })),
        }).post(
          mockFormRequest(
            "/admin/test/1/delete",
            { confirmIdentifier: "Alpha", csrfToken },
            cookie,
          ),
          1,
        ),
      );

      expect(await response.text()).toBe("stayed");
    });

    it("redirects to the place the success function names", async () => {
      const cookie = await testCookie();
      const csrfToken = await testCsrfToken();

      const response = await withRequestContext(() =>
        build({
          successRedirect: (model, id) => `/admin/test/${model.name}/${id}`,
        }).post(
          mockFormRequest(
            "/admin/test/7/delete",
            { confirmIdentifier: "Alpha", csrfToken },
            cookie,
          ),
          7,
        ),
      );

      assertStringIncludes(
        response.headers.get("location") ?? "",
        "/admin/test/Alpha/7",
      );
    });

    it("answers with the given not-found response", async () => {
      const cookie = await testCookie();

      const response = await build({
        entityPart: () => ({ reads: [], rows: () => null }),
        onNotFound: () =>
          Promise.resolve(new Response("custom-not-found", { status: 410 })),
      }).get(
        mockRequest("/admin/test/999/delete", { headers: { cookie } }),
        999,
      );

      expect(response.status).toBe(410);
      expect(await response.text()).toBe("custom-not-found");
    });

    it("answers with the plain 404 when no custom response is given", async () => {
      const cookie = await testCookie();

      const response = await build({
        entityPart: () => ({ reads: [], rows: () => null }),
      }).get(
        mockRequest("/admin/test/999/delete", { headers: { cookie } }),
        999,
      );

      expect(response.status).toBe(404);
    });

    it("answers with the pre-validation's rejection", async () => {
      const cookie = await testCookie();
      const csrfToken = await testCsrfToken();
      const rejection = new Response("blocked", {
        headers: { "x-hit": "1" },
        status: 418,
      });

      const getResponse = await build({
        preValidate: () => Promise.resolve(rejection),
      }).get(mockRequest("/admin/test/1/delete", { headers: { cookie } }), 1);
      expect(getResponse.status).toBe(418);

      const postResponse = await withRequestContext(() =>
        build({
          preValidate: () => Promise.resolve(rejection),
        }).post(
          mockFormRequest(
            "/admin/test/1/delete",
            { confirmIdentifier: "Alpha", csrfToken },
            cookie,
          ),
          1,
        ),
      );
      expect(postResponse.status).toBe(418);
    });

    it("blocks a non-owner session unless the route declares the role", async () => {
      const managerCookie = await createTestManagerSession();
      const csrf = await testCsrfToken();

      const blocked = await build().get(
        mockRequest("/admin/test/1/delete", {
          headers: { cookie: managerCookie },
        }),
        1,
      );
      expect(blocked.status).toBe(403);

      // The attendee delete declares the staff floor, so the same manager
      // session gets through: the route, not the caller, decides.
      const staffResponse = await build({
        path: "/admin/attendees/:attendeeId/delete",
      }).get(
        mockRequest("/admin/test/1/delete", {
          headers: { cookie: managerCookie },
        }),
        1,
      );
      expect(await staffResponse.text()).toBe("page");

      const staffPost = await withRequestContext(() =>
        build({
          path: "/admin/attendees/:attendeeId/delete",
        }).post(
          mockFormRequest(
            "/admin/test/1/delete",
            { confirmIdentifier: "Alpha", csrfToken: csrf },
            managerCookie,
          ),
          1,
        ),
      );
      assertStringIncludes(
        staffPost.headers.get("location") ?? "",
        "/admin/test",
      );
    });

    it("uses the guard pair an explicit auth option names", async () => {
      const calls: string[] = [];
      const handlers = createConfirmedHandlers<
        { label: string },
        { who: string }
      >({
        auth: {
          requireSession: async (request, handler) => {
            calls.push(`session:${request.url}`);
            return handler({ who: "session" });
          },
          withForm: async (request, handler) => {
            calls.push(`form:${request.url}`);
            return withRequestContext(() => {
              setCachedSession({
                adminLevel: "owner",
                token: "test-token",
                userId: 1,
                wrappedDataKey: null,
              });
              return handler(new FormParams({}));
            });
          },
        },
        entityPart: () => ({ reads: [], rows: () => ({ label: "Beta" }) }),
        identifier: (model) => Promise.resolve(model.label),
        identifierLabel: "Label",
        onConfirm: () => Promise.resolve(),
        path: "/admin/pair/:id/go",
        render: () => Promise.resolve("rendered"),
        successMessage: "done",
        successRedirect: "/after",
      });

      await handlers.get(mockRequest("/admin/pair/1/go"), 1);
      await handlers.post(mockFormRequest("/admin/pair/1/go"), 1);

      expect(calls).toEqual([
        `session:${new URL("http://localhost/admin/pair/1/go")}`,
        `form:${new URL("http://localhost/admin/pair/1/go")}`,
      ]);
    });

    it("returns 404 when entityPart misses without reading guardPart", async () => {
      const cookie = await testCookie();
      const handlers = createConfirmedHandlers<{ name: string }>({
        ...defaults,
        entityPart: () => ({ reads: [], rows: () => null }),
        guardPart: () => ({
          reads: [],
          rows: () => {
            throw new Error("guardPart must not be read");
          },
        }),
      });

      const response = await handlers.get(
        mockRequest("/admin/test/1/delete", { headers: { cookie } }),
        1,
      );

      expect(response.status).toBe(404);
    });
  });
});
