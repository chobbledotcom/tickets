/**
 * The CSRF check and the body it reads, per body mode.
 *
 * A JSON call carries its token in the `x-csrf-token` header; a form carries
 * it in a `csrfToken` field. A read-only JSON call needs no token at all,
 * because it cannot change anything, and an API key needs none either — the
 * key is the secret.
 */

import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { ADMIN_API, SCANNER_JSON, withAuth } from "#routes/auth.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { setupErrorSpy } from "#test-utils/error-spy.ts";
import { mockRequest } from "#test-utils/request.ts";
import {
  createTestApiKeyToken,
  getTestSession,
  requestAsApiKey,
  testCsrfToken,
} from "#test-utils/session.ts";

const FORBIDDEN = 403;
const OK = 200;

/** Run a policy and answer with what the body parsed to, so a refusal and an
 * admission can never read the same. */
const run = async (
  policy: Parameters<typeof withAuth>[1],
  request: Request,
): Promise<Response> =>
  await withAuth(request, policy, (_session, body) =>
    Promise.resolve(Response.json({ body: JSON.parse(JSON.stringify(body)) })),
  );

const jsonRequest = async (
  method: string,
  opts: { token?: string; contentType?: string; body?: string } = {},
): Promise<Request> => {
  const { cookie } = await getTestSession();
  const headers = new Headers({ cookie, host: "localhost" });
  if (opts.token !== undefined) headers.set("x-csrf-token", opts.token);
  if (opts.contentType !== undefined) {
    headers.set("content-type", opts.contentType);
  }
  return new Request("http://localhost/api/admin/x", {
    ...(method === "GET" || method === "HEAD"
      ? {}
      : { body: opts.body ?? "{}" }),
    headers,
    method,
  });
};

describeWithEnv("a JSON call that changes something", { db: true }, () => {
  const errors = setupErrorSpy();

  it("is admitted with the token in the x-csrf-token header", async () => {
    const request = await jsonRequest("POST", {
      contentType: "application/json",
      token: await testCsrfToken(),
    });

    expect((await run(ADMIN_API, request)).status).toBe(OK);
  });

  it("is refused without a token, and the refusal is logged", async () => {
    const request = await jsonRequest("POST", {
      contentType: "application/json",
    });

    expect((await run(ADMIN_API, request)).status).toBe(FORBIDDEN);
    expect(errors.contains("JSON API")).toBe(true);
  });

  it("is refused with a token that is not ours", async () => {
    const request = await jsonRequest("POST", {
      contentType: "application/json",
      token: "not-a-real-token",
    });

    expect((await run(ADMIN_API, request)).status).toBe(FORBIDDEN);
  });

  it("is admitted on an API key with no token at all", async () => {
    // The key is the secret, so there is nothing for a CSRF token to add.
    const apiKey = await createTestApiKeyToken();
    const request = requestAsApiKey("/api/admin/x", apiKey, {
      body: "{}",
      headers: { "content-type": "application/json" },
      method: "POST",
    });

    expect((await run(ADMIN_API, request)).status).toBe(OK);
  });
});

describeWithEnv("a JSON call that only reads", { db: true }, () => {
  it("needs no token, because it cannot change anything", async () => {
    // A calendar client fetching an .ics feed cannot attach a header.
    expect((await run(ADMIN_API, await jsonRequest("GET"))).status).toBe(OK);
  });

  it("needs none for a HEAD either", async () => {
    expect((await run(ADMIN_API, await jsonRequest("HEAD"))).status).toBe(OK);
  });

  it("is still refused a token-less write", async () => {
    const request = await jsonRequest("PUT", {
      contentType: "application/json",
    });

    expect((await run(SCANNER_JSON, request)).status).toBe(FORBIDDEN);
  });
});

describeWithEnv("what a JSON body must look like", { db: true }, () => {
  const errors = setupErrorSpy();

  const post = async (
    opts: { contentType?: string; body?: string } = {},
  ): Promise<Response> =>
    await run(
      ADMIN_API,
      await jsonRequest("POST", { ...opts, token: await testCsrfToken() }),
    );

  it("refuses a write that is not sent as JSON", async () => {
    const response = await post({ body: "hello", contentType: "text/plain" });

    expect(response.status).toBe(415);
    assertStringIncludes(await response.text(), "Invalid Content-Type");
  });

  it("refuses JSON that does not parse", async () => {
    const response = await post({
      body: "{ not json",
      contentType: "application/json",
    });

    expect(response.status).toBe(400);
    assertStringIncludes(await response.text(), "Invalid request body");
    expect(errors.contains("Malformed JSON body")).toBe(true);
  });

  it("refuses JSON that parses to something other than an object", async () => {
    const response = await post({
      body: "[1,2]",
      contentType: "application/json",
    });

    expect(response.status).toBe(400);
    assertStringIncludes(await response.text(), "Invalid request body");
  });

  it("hands the parsed object to the handler", async () => {
    const response = await post({
      body: JSON.stringify({ hello: "there" }),
      contentType: "application/json",
    });

    expect(await response.json()).toEqual({ body: { hello: "there" } });
  });

  it("lets a read with no JSON body through as an empty object", async () => {
    const { cookie } = await getTestSession();
    const response = await run(
      ADMIN_API,
      new Request("http://localhost/api/admin/x", {
        headers: { cookie, host: "localhost" },
      }),
    );

    expect(await response.json()).toEqual({ body: {} });
  });
});

/** A body mode that always carries its token in a `csrfToken` field, whatever
 * the method. Both such modes answer the same three questions, so they are
 * asked once: `run` authenticates the request and answers with the `hello`
 * field, so an admission and a refusal can never read the same. */
const carriesItsTokenInAField = (
  what: string,
  build: (fields: Record<string, string>) => Promise<Request>,
  run: (request: Request) => Promise<Response>,
): void =>
  describeWithEnv(what, { db: true }, () => {
    it("is admitted with the token in its csrfToken field", async () => {
      const response = await run(
        await build({ csrfToken: await testCsrfToken(), hello: "there" }),
      );

      expect(response.status).toBe(OK);
      expect(await response.text()).toBe("there");
    });

    it("is refused when the field is missing", async () => {
      const response = await run(await build({ hello: "there" }));

      expect(response.status).toBe(FORBIDDEN);
      expect(await response.text()).toBe("Invalid CSRF token");
    });

    it("is refused when the field holds padding rather than a token", async () => {
      const response = await run(
        await build({ csrfToken: "   ", hello: "there" }),
      );

      expect(response.status).toBe(FORBIDDEN);
    });
  });

const formBody = async (fields: Record<string, string>): Promise<Request> => {
  const { cookie } = await getTestSession();
  return new Request("http://localhost/admin/x", {
    body: new URLSearchParams(fields).toString(),
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      cookie,
      host: "localhost",
    },
    method: "POST",
  });
};

const multipartBody = async (
  fields: Record<string, string>,
): Promise<Request> => {
  const { cookie } = await getTestSession();
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return new Request("http://localhost/admin/x", {
    body: form,
    headers: { cookie, host: "localhost" },
    method: "POST",
  });
};

carriesItsTokenInAField("a form submission", formBody, (request) =>
  withAuth(request, { body: "form" }, (_session, form) =>
    Promise.resolve(new Response(form.getString("hello"))),
  ),
);

carriesItsTokenInAField("a multipart submission", multipartBody, (request) =>
  withAuth(request, { body: "multipart" }, (_session, formData) =>
    Promise.resolve(new Response(String(formData.get("hello")))),
  ),
);

describeWithEnv("a multipart read failure", { db: true }, () => {
  it("propagates a lost connection instead of blaming the form", async () => {
    const { cookie } = await getTestSession();
    const failure = new Error("Upload interrupted");
    const init = {
      body: new ReadableStream<Uint8Array>({
        pull() {
          throw failure;
        },
      }),
      duplex: "half",
      headers: { "content-type": "multipart/form-data; boundary=file", cookie },
      method: "POST",
    };
    const request = mockRequest("/admin/images", init);
    await expect(run({ body: "multipart" }, request)).rejects.toBe(failure);
  });
});

describeWithEnv("a form sent as a read", { db: true }, () => {
  it("is still refused without a token, because a form always writes", async () => {
    const { cookie } = await getTestSession();
    const request = new Request("http://localhost/admin/x", {
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        cookie,
        host: "localhost",
      },
    });

    const response = await withAuth(request, { body: "form" }, () =>
      Promise.resolve(new Response("in")),
    );

    expect(response.status).toBe(FORBIDDEN);
  });
});
