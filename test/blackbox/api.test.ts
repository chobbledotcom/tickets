import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import {
  createApi,
  createSessionApi,
  expectApiDeleteOk,
  expectApiError,
  expectJson,
} from "#test/blackbox/api.ts";
import { createApp, inProcess, type Target } from "#test/blackbox/driver.ts";
import { openApi } from "#test/blackbox/seed.ts";
import { openSessionApi } from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";

/** A target that records each request and answers with `text`. */
const recording = (text: string, status = 200) => {
  const requests: Request[] = [];
  const target: Target = (request) => {
    requests.push(request);
    return Promise.resolve(new Response(text, { status }));
  };
  return { requests, target };
};

describe("createApi", () => {
  it("sends the key with every request, and JSON only when there is a body", async () => {
    const { requests, target } = recording('{"ok":true}');
    const api = createApi(target, "k1");
    await api.get("/api/admin/listings");
    await api.post("/api/admin/listings", { name: "A" });
    expect(
      requests.map((request) => request.headers.get("authorization")),
    ).toEqual(["Bearer k1", "Bearer k1"]);
    expect(
      requests.map((request) => request.headers.get("content-type")),
    ).toEqual([null, "application/json"]);
    expect(await requests[1]!.text()).toBe('{"name":"A"}');
  });

  it("uses the method that each call names", async () => {
    const { requests, target } = recording('{"status":"ok"}');
    const api = createApi(target, "k1");
    expectJson(
      await api.put("/p", { a: 1 }),
      200,
      v.object({ status: v.string() }),
    );
    await expectApiDeleteOk(api, "/d", "x");
    await api.del("/d2");
    expect(requests.map((request) => request.method)).toEqual([
      "PUT",
      "DELETE",
      "DELETE",
    ]);
    expect(await requests[1]!.text()).toBe('{"confirm_identifier":"x"}');
    expect(await requests[2]!.text()).toBe("");
  });

  it("answers with the status and the parsed body", async () => {
    const { target } = recording('{"error":"no"}', 400);
    expectApiError(await createApi(target, "k1").get("/x"), 400, "no");
  });

  it("reads an empty answer as null", async () => {
    const { target } = recording("");
    expect(await createApi(target, "k1").get("/x")).toEqual({
      body: null,
      status: 200,
    });
  });

  it("fails and shows the text when the answer is not JSON", async () => {
    const { target } = recording("<html>oops</html>", 502);
    await expect(createApi(target, "k1").get("/x")).rejects.toThrow(
      "The API answered /x with text that is not JSON: <html>oops</html>",
    );
  });

  it("createSessionApi sends cookie, same-origin, and optional CSRF header", async () => {
    const { requests, target } = recording('{"ok":true}');
    await createSessionApi(target, "session=abc").get("/r");
    await createSessionApi(target, "session=abc", "tok-1").put("/w", { a: 1 });
    expect(
      requests.map((request) => [
        request.headers.get("cookie"),
        request.headers.get("origin"),
        request.headers.get("x-csrf-token"),
        request.headers.get("authorization"),
      ]),
    ).toEqual([
      ["session=abc", "http://localhost", null, null],
      ["session=abc", "http://localhost", "tok-1", null],
    ]);
  });
});

describeWithEnv("admin API against the app", { db: true }, () => {
  it("refuses a key that the owner never made", async () => {
    const answer = await createApi(inProcess, "not-a-key").get(
      "/api/admin/listings",
    );
    expect(answer.status).toBe(401);
  });

  it("answers a key that the owner made on the keys page", async () => {
    const owner = createApp(inProcess);
    await owner.logIn();
    const answer = await (await openApi(owner)).get("/api/admin/listings");
    expect(answer.status).toBe(200);
  });

  it("answers an owner session with a live signed CSRF token", async () => {
    const owner = createApp(inProcess);
    await owner.logIn();
    const sessionApi = await openSessionApi(owner);
    expect((await sessionApi.get("/api/admin/listings")).status).toBe(200);
  });
});
