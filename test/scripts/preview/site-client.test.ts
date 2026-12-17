import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stateCell } from "#scripts/fp.ts";
import type { Send } from "#scripts/http-session.ts";
import {
  createSiteClient,
  csrfTokenOrNull,
  formEntriesOrNull,
} from "#scripts/preview/site-client.ts";

const FORM = `<form method="post" action="/save">
  <input type="hidden" name="csrfToken" value="t&amp;1">
  <input type="text" name="title" value="A &lt;b&gt; &quot;c&quot; &#39;d&#39;">
  <input type="password" name="secret">
  <input type="checkbox" name="ticked" checked>
  <input type="checkbox" name="unticked">
  <input type="radio" name="choice" value="a" checked>
  <input type="radio" name="choice" value="b">
  <input name="untyped" value="u">
  <input type="text" name="off" value="x" disabled>
  <input type="submit" name="go" value="Go">
  <input type="text" value="nameless">
</form>
<form method="post" action="/other"><input type="hidden" name="o" value="1"></form>`;

/** A site that serves `FORM` on every GET and records each request. */
const site = (extra: (request: Request) => Response | null = () => null) => {
  const requests: Request[] = [];
  const send: Send = (request) => {
    requests.push(request.clone());
    const special = extra(request);
    if (special !== null) return Promise.resolve(special);
    return Promise.resolve(
      new Response(request.method === "GET" ? FORM : "saved"),
    );
  };
  return { requests, send };
};

const bodyOf = async (request: Request | undefined): Promise<string> =>
  (await request?.text()) ?? "";

/** What a browser sends for `FORM`, with some fields replaced: the name of the
 * case, the fields, and the entries of the body. */
/* jscpd:ignore-start -- static data, not code */
const BODIES: [
  name: string,
  fields: Record<string, string | null>,
  entries: [string, string][],
][] = [
  [
    "sends the entries that a browser sends, with each entity decoded",
    {},
    [
      ["csrfToken", "t&1"],
      ["title", `A <b> "c" 'd'`],
      ["secret", ""],
      ["ticked", "on"],
      ["choice", "a"],
      ["untyped", "u"],
    ],
  ],
  [
    "replaces a named field, adds a new one, and drops a null one",
    { added: "new", choice: "b", secret: "s3", ticked: null },
    [
      ["csrfToken", "t&1"],
      ["title", `A <b> "c" 'd'`],
      ["secret", "s3"],
      ["choice", "b"],
      ["untyped", "u"],
      ["added", "new"],
    ],
  ],
];
/* jscpd:ignore-end */

/** A page that offers no form that the client can send: the name of the case,
 * the page, the action asked for, and the error that the client gives. */
/* jscpd:ignore-start -- static data, not code */
const UNUSABLE_PAGES: [
  name: string,
  html: string,
  action: string,
  message: string,
][] = [
  [
    "lists a form that has no action as (none)",
    '<form method="post"></form>',
    "/save",
    "Forms: (none).",
  ],
  [
    "fails when the page has no form at all",
    "<p>none</p>",
    "/page",
    "Forms: none.",
  ],
  [
    "fails for a form that needs a multipart body",
    '<form action="/up" enctype="multipart/form-data"></form>',
    "/up",
    'The form with action "/up" needs multipart.',
  ],
];
/* jscpd:ignore-end */

describe("createSiteClient", () => {
  it("reads a page, with the status, the address it names, and its html", async () => {
    const { send } = site(
      () =>
        new Response("<p>x</p>", {
          headers: { location: "/next" },
          status: 302,
        }),
    );

    expect(await createSiteClient("https://s.example", send).get("/a")).toEqual(
      {
        html: "<p>x</p>",
        location: "/next",
        status: 302,
      },
    );
  });

  it("says that an answer names no address with null", async () => {
    const { send } = site();

    expect(
      (await createSiteClient("https://s.example", send).get("/a")).location,
    ).toBeNull();
  });

  for (const [name, fields, entries] of BODIES) {
    it(name, async () => {
      const { requests, send } = site();

      await createSiteClient("https://s.example", send).submit(
        "/page",
        fields,
        "/save",
      );

      expect(await bodyOf(requests[1])).toBe(
        new URLSearchParams(entries).toString(),
      );
    });
  }

  it("posts to the action of the form, to the same site, as a url-encoded form", async () => {
    const { requests, send } = site();

    await createSiteClient("https://s.example", send).submit(
      "/page",
      {},
      "/save",
    );

    const sent = requests[1];
    expect([
      sent?.method,
      sent?.url,
      sent?.headers.get("content-type"),
    ]).toEqual([
      "POST",
      "https://s.example/save",
      "application/x-www-form-urlencoded",
    ]);
    expect(new URL(requests[0]?.url ?? "").pathname).toBe("/page");
  });

  it("adds a checked value without replacing other choices of that name", async () => {
    const { requests, send } = site();
    const client = createSiteClient("https://s.example", send);
    const html = `<form action="/save">
      <input type="checkbox" name="userIds" value="7" checked>
      <input type="checkbox" name="userIds" value="8">
      <input type="checkbox" name="userIds" value="9" checked>
    </form>`;
    await client.submitHtml(html, {}, "/save", ["userIds", "8"]);
    const sent = new URLSearchParams(await bodyOf(requests[0]));
    expect(sent.getAll("userIds")).toEqual(["7", "9", "8"]);
  });

  it("finds the form by the address of the page when no action is named", async () => {
    const { requests, send } = site();

    await createSiteClient("https://s.example", send).submit("/save", {});

    expect(requests[1]?.url).toBe("https://s.example/save");
  });

  it("fails with the actions that the page offers when it has no such form", async () => {
    const { send } = site();

    await expect(
      createSiteClient("https://s.example", send).submit(
        "/page",
        {},
        "/nowhere",
      ),
    ).rejects.toThrow(
      'The page offers no form with action "/nowhere". Forms: /save, /other.',
    );
  });

  for (const [name, html, action, message] of UNUSABLE_PAGES) {
    it(name, async () => {
      const send: Send = () => Promise.resolve(new Response(html));

      await expect(
        createSiteClient("https://s.example", send).submit("/page", {}, action),
      ).rejects.toThrow(message);
    });
  }

  it("sends an empty body for a form that has no inputs", async () => {
    const requests: Request[] = [];
    const send: Send = (request) => {
      requests.push(request.clone());
      return Promise.resolve(new Response('<form action="/empty"></form>'));
    };

    await createSiteClient("https://s.example", send).submit("/empty", {});

    expect(await bodyOf(requests[1])).toBe("");
  });

  it("keeps the cookies that the site sets, and drops the ones that it expires", async () => {
    const { requests, send } = site((request) => {
      const { pathname } = new URL(request.url);
      if (pathname === "/set") {
        const headers = new Headers();
        headers.append("set-cookie", "a=1; Path=/; Secure");
        headers.append("set-cookie", "b=2; Path=/");
        return new Response("", { headers });
      }
      if (pathname === "/expire") {
        return new Response("", {
          headers: { "set-cookie": "a=; Max-Age=0; Path=/" },
        });
      }
      return null;
    });
    const client = createSiteClient("https://s.example", send);

    await client.get("/set");
    await client.get("/expire");
    await client.get("/after");

    expect(requests.map((request) => request.headers.get("cookie"))).toEqual([
      null,
      "a=1; b=2",
      "b=2",
    ]);
  });

  it("merges cookies across concurrent responses without dropping earlier ones", async () => {
    const second = Promise.withResolvers<Response>();
    const third = Promise.withResolvers<Response>();
    const sentCookies = stateCell<readonly (string | null)[]>([]);
    const send: Send = (request) => {
      sentCookies.update((list) => [...list, request.headers.get("cookie")]);
      const { pathname } = new URL(request.url);
      if (pathname === "/first") {
        return Promise.resolve(
          new Response("", { headers: { "set-cookie": "a=1; Path=/" } }),
        );
      }
      if (pathname === "/second") return second.promise;
      if (pathname === "/third") return third.promise;
      return Promise.resolve(new Response("ok"));
    };
    const client = createSiteClient("https://s.example", send);

    const firstDone = client.get("/first");
    const secondDone = client.get("/second");
    const thirdDone = client.get("/third");

    await firstDone;
    second.resolve(
      new Response("", { headers: { "set-cookie": "b=2; Path=/" } }),
    );
    await secondDone;
    third.resolve(new Response("plain"));
    await Promise.all([firstDone, secondDone, thirdDone]);
    await client.get("/after");

    expect(sentCookies.get()).toEqual([null, null, null, "a=1; b=2"]);
  });

  it("keeps form input values whose names match Object.prototype keys", async () => {
    const { requests, send } = site();
    const html =
      '<form action="/save"><input name="toString" value="abc"></form>';

    await createSiteClient("https://s.example", send).submitHtml(
      html,
      {},
      "/save",
    );

    expect(await bodyOf(requests[0])).toBe("toString=abc");
  });

  it("ignores malformed Set-Cookie headers lacking a name=value pair", async () => {
    const { requests, send } = site((request) => {
      if (new URL(request.url).pathname === "/malformed") {
        const headers = new Headers();
        headers.append("set-cookie", "foo; Path=/");
        headers.append("set-cookie", "=bar; Path=/");
        return new Response("", { headers });
      }
      return null;
    });
    const client = createSiteClient("https://s.example", send);

    await client.get("/malformed");
    await client.get("/after");

    expect(requests.map((request) => request.headers.get("cookie"))).toEqual([
      null,
      null,
    ]);
  });
});

describe("createSiteClient JSON and CSRF", () => {
  it("reads the CSRF token from a form and decodes it", async () => {
    const { send } = site();

    expect(
      await createSiteClient("https://s.example", send).csrfToken("/page"),
    ).toBe("t&1");
  });

  it("refuses a page that carries no CSRF token", async () => {
    const send: Send = () => Promise.resolve(new Response("<p>none</p>"));

    await expect(
      createSiteClient("https://s.example", send).csrfToken("/page"),
    ).rejects.toThrow("The page /page offers no CSRF token.");
  });

  it("sends JSON with the cookie and CSRF token, and reads the answer", async () => {
    const requests: Request[] = [];
    const send: Send = (request) => {
      // single-assignment-ignore: test log collects requests
      requests.push(request.clone());
      return Promise.resolve(
        new URL(request.url).pathname === "/set"
          ? new Response("", { headers: { "set-cookie": "a=1; Path=/" } })
          : new Response(JSON.stringify({ ok: true }), { status: 201 }),
      );
    };
    const client = createSiteClient("https://s.example", send);

    await client.get("/set");
    const answer = await client.json("POST", "/api", { name: "x" }, "t1");

    expect(answer).toEqual({ body: { ok: true }, status: 201 });
    const sent = requests[1];
    expect([sent?.method, sent?.headers.get("content-type")]).toEqual([
      "POST",
      "application/json",
    ]);
    expect(sent?.headers.get("x-csrf-token")).toBe("t1");
    expect(sent?.headers.get("cookie")).toBe("a=1");
    expect(await sent?.json()).toEqual({ name: "x" });
  });

  it("sends a JSON read with no body and no CSRF token", async () => {
    const requests: Request[] = [];
    const send: Send = (request) => {
      // single-assignment-ignore: test log collects requests
      requests.push(request.clone());
      return Promise.resolve(new Response(null, { status: 204 }));
    };
    const client = createSiteClient("https://s.example", send);

    expect(await client.json("GET", "/api")).toEqual({
      body: null,
      status: 204,
    });
    expect([requests[0]?.method, requests[0]?.body]).toEqual(["GET", null]);
    expect(requests[0]?.headers.get("x-csrf-token")).toBeNull();
    expect(requests[0]?.headers.get("content-type")).toBeNull();
  });

  it("submits an already-fetched form without a second GET", async () => {
    const { requests, send } = site();

    await createSiteClient("https://s.example", send).submitHtml(
      FORM,
      { choice: "b" },
      "/save",
    );

    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("POST");
    expect(await bodyOf(requests[0])).toContain("choice=b");
  });

  it("inspects form entries and CSRF tokens directly from HTML", () => {
    expect(csrfTokenOrNull(FORM)).toBe("t&1");
    expect(csrfTokenOrNull("<p>none</p>")).toBeNull();
    expect(formEntriesOrNull(FORM, "/other")).toEqual([["o", "1"]]);
    expect(formEntriesOrNull(FORM, "/missing")).toBeNull();
  });
});
