import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import { createDesktopHandler } from "#src/desktop/handler.ts";

const request = (path = "/", method = "GET"): Request =>
  new Request(`http://127.0.0.1${path}`, { method });

const clientInfo = { remoteAddr: { hostname: "127.0.0.1" } };

describe("desktop request handler", () => {
  it("opens setup before the site is configured and forwards query and info", async () => {
    const inner = spy((incoming: Request, info: typeof clientInfo) =>
      Promise.resolve(
        new Response(
          `${new URL(incoming.url).pathname}${new URL(incoming.url).search}:${info.remoteAddr.hostname}`,
        ),
      ),
    );
    const handler = createDesktopHandler(inner);

    const response = await handler(request("/?step=1"), clientInfo);

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/setup/");
    const call = inner.calls[0];
    expect(new URL(call?.args[0].url ?? "").pathname).toBe("/setup/");
    expect(new URL(call?.args[0].url ?? "").search).toBe("?step=1");
    expect(call?.args[1]).toEqual(clientInfo);
  });

  it("opens login after setup is complete", async () => {
    const handler = createDesktopHandler(() =>
      Promise.resolve(
        new Response(null, { headers: { location: "/" }, status: 302 }),
      ),
    );

    const response = await handler(request(), clientInfo);

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/admin/login");
  });

  it("passes other setup redirects through unchanged", async () => {
    const handler = createDesktopHandler(() =>
      Promise.resolve(
        new Response(null, {
          headers: { location: "/setup/continue" },
          status: 302,
        }),
      ),
    );

    const response = await handler(request(), clientInfo);

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/setup/continue");
  });

  it("passes setup failures through unchanged", async () => {
    const handler = createDesktopHandler(() =>
      Promise.resolve(
        new Response("Unavailable", {
          headers: { location: "/" },
          status: 503,
        }),
      ),
    );

    const response = await handler(request(), clientInfo);

    expect(response.status).toBe(503);
    expect(await response.text()).toBe("Unavailable");
  });

  it("passes other paths through unchanged", async () => {
    const inner = spy((_incoming: Request, _info: typeof clientInfo) =>
      Promise.resolve(new Response("Login")),
    );
    const handler = createDesktopHandler(inner);

    const response = await handler(request("/admin/login"), clientInfo);

    expect(new URL(inner.calls[0]?.args[0].url ?? "").pathname).toBe(
      "/admin/login",
    );
    expect(inner.calls[0]?.args[1]).toEqual(clientInfo);
    expect(await response.text()).toBe("Login");
  });

  it("passes root form submissions through unchanged", async () => {
    const inner = spy((_incoming: Request, _info: typeof clientInfo) =>
      Promise.resolve(new Response(null, { status: 204 })),
    );
    const handler = createDesktopHandler(inner);

    const response = await handler(request("/", "POST"), clientInfo);

    expect(inner.calls[0]?.args[0].method).toBe("POST");
    expect(response.status).toBe(204);
  });
});
