// test-groups: run-alone - this suite verifies isolate-lived wake throttling.
import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeEach, describe, it } from "@std/testing/bdd";
import {
  bufferRequestIfNeeded,
  canCheckPublicMaintenance,
  ensureCustomCssResponse,
  isAdminPageRequest,
  isSetupPath,
  runOrganicMaintenanceWhenDue,
  shouldPrefetchSettings,
  trackingRedirectLocation,
  withDraftPage,
} from "#routes/app/rules.ts";
import { resetAllCaches } from "#shared/cache-registry.ts";

const request = (method: string, contentType?: string): Request =>
  new Request("https://example.com/path", {
    ...(contentType ? { headers: { "content-type": contentType } } : {}),
    method,
  });

describe("request rules", () => {
  beforeEach(() => {
    resetAllCaches();
  });

  it("buffers an eligible request body", async () => {
    const original = new Request("https://example.com/path", {
      body: "payload",
      headers: { "content-type": "application/json" },
      method: "POST",
    });

    const buffered = await bufferRequestIfNeeded(original);

    expect(buffered).not.toBe(original);
    expect(await buffered.text()).toBe("payload");
  });

  it("keeps an ineligible request unchanged", async () => {
    const original = request("POST", "text/plain");
    expect(await bufferRequestIfNeeded(original)).toBe(original);
  });

  it("opens admin pages only for GET requests under the admin prefix", () => {
    expect(isAdminPageRequest("GET", "admin")).toBe(true);
    expect(isAdminPageRequest("POST", "admin")).toBe(false);
    expect(isAdminPageRequest("GET", "ticket")).toBe(false);
  });

  it("runs organic maintenance only after safe successful reads", async () => {
    const calls: string[] = [];
    const run = (name: string) => () => {
      calls.push(name);
    };
    await runOrganicMaintenanceWhenDue("GET", "/", 200, run("get"), 0);
    await runOrganicMaintenanceWhenDue(
      "HEAD",
      "/admin",
      204,
      run("head"),
      60_000,
    );
    await runOrganicMaintenanceWhenDue("POST", "/", 200, run("post"), 120_000);
    await runOrganicMaintenanceWhenDue("GET", "/", 199, run("early"), 120_000);
    await runOrganicMaintenanceWhenDue("GET", "/", 404, run("error"), 120_000);
    await runOrganicMaintenanceWhenDue(
      "GET",
      "/terms",
      304,
      run("cached"),
      120_000,
    );
    expect(calls).toEqual(["get", "head", "cached"]);
  });

  it("excludes checkout, payment, webhook, and setup paths", async () => {
    const calls: string[] = [];
    for (const path of [
      "/api/listing/book",
      "/calculate/listing",
      "/order",
      "/pay/token",
      "/payment/webhook",
      "/renew",
      "/sms/webhook",
      "/ticket/listing",
      "/setup",
      "/",
    ]) {
      await runOrganicMaintenanceWhenDue(
        "GET",
        path,
        200,
        () => {
          calls.push(path);
        },
        120_000,
      );
    }
    expect(calls).toEqual(["/"]);
  });

  it("checks whether a public page can wake organic maintenance", async () => {
    expect(canCheckPublicMaintenance("/sitemap.xml")).toBe(false);
    expect(canCheckPublicMaintenance("/order")).toBe(false);
    expect(canCheckPublicMaintenance("/listings")).toBe(true);
    await runOrganicMaintenanceWhenDue("GET", "/listings", 200, () => {});
    expect(canCheckPublicMaintenance("/listings")).toBe(false);
  });

  it("throttles repeated organic wakes in one warm isolate", async () => {
    const calls: number[] = [];
    const run = (time: number) => () => {
      calls.push(time);
    };
    await runOrganicMaintenanceWhenDue("GET", "/", 200, run(240_000), 240_000);
    await runOrganicMaintenanceWhenDue("GET", "/", 200, run(299_999), 299_999);
    await runOrganicMaintenanceWhenDue("GET", "/", 200, run(300_000), 300_000);
    expect(calls).toEqual([240_000, 300_000]);
  });

  it("never sends a draft to another public page or across the admin boundary", async () => {
    const refused = new Response("Invalid", { status: 422 });
    const render = (): Promise<Response> => {
      throw new Error("The wrong page received the draft");
    };
    for (const [source, page] of [
      ["/admin/listing/3", "/administration"],
      ["/admin/listing/3", "/contact"],
      ["/contact", "/admin/login"],
      ["/ticket/a", "/ticket/b"],
    ] as const) {
      expect(await withDraftPage(source, page, refused, render)).toBe(refused);
    }
  });

  it("recognizes only the setup path family", () => {
    expect(isSetupPath("/setup")).toBe(true);
    expect(isSetupPath("/setup/")).toBe(true);
    expect(isSetupPath("/setup/account")).toBe(true);
    expect(isSetupPath("/setups")).toBe(false);
    expect(isSetupPath("/")).toBe(false);
  });

  it("prefetches settings only outside setup", () => {
    expect(shouldPrefetchSettings("/")).toBe(true);
    expect(shouldPrefetchSettings("/setup")).toBe(false);
    expect(shouldPrefetchSettings("/setup/account")).toBe(false);
  });

  it("returns a clean location only for tracked GET requests", () => {
    const tracked = new URL(
      "https://example.com/ticket/one?keep=yes&utm_source=test",
    );
    expect(trackingRedirectLocation(tracked, "GET")).toBe(
      "/ticket/one?keep=yes",
    );
    expect(trackingRedirectLocation(tracked, "POST")).toBeNull();
    expect(
      trackingRedirectLocation(
        new URL("https://example.com/ticket/one"),
        "GET",
      ),
    ).toBeNull();
  });

  it("turns an HTML custom CSS fallback into an empty stylesheet", async () => {
    const response = ensureCustomCssResponse(
      "/custom.css",
      new Response("<h1>Error</h1>", {
        headers: { "content-type": "text/html" },
      }),
    );
    assertStringIncludes(
      response.headers.get("content-type") ?? "",
      "text/css",
    );
    expect(await response.text()).toBe("");
  });

  it("preserves valid CSS, redirects, and responses for other paths", () => {
    const css = new Response("body {}", {
      headers: { "content-type": "text/css" },
    });
    const redirect = new Response(null, { status: 301 });
    const html = new Response("page", {
      headers: { "content-type": "text/html" },
    });
    expect(ensureCustomCssResponse("/custom.css", css)).toBe(css);
    expect(ensureCustomCssResponse("/custom.css", redirect)).toBe(redirect);
    expect(ensureCustomCssResponse("/other", html)).toBe(html);
  });
});
