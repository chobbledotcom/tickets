import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { configureSite, type SitePlan } from "#scripts/preview/configure.ts";
import { createSiteClient } from "#scripts/preview/site-client.ts";
import type { Pace } from "#scripts/preview/steps.ts";
import { notActivatedPageMeta } from "#shared/update-page-markers.ts";
import {
  type FakeSiteOptions,
  fakeSite,
  htmlPage,
  redirect,
} from "./fake-site.ts";

const PLAN: SitePlan = {
  owner: { password: "pw", username: "owner" },
  providers: [
    { fields: { secret: "a" }, id: "sumup" },
    { fields: { secret: "b" }, id: "square" },
  ],
};

type SiteTestOptions = FakeSiteOptions & {
  firstPages?: { path: string; replies: (() => Response)[] };
  lostPost?: string;
};

const run = async ({ firstPages, lostPost, ...options }: SiteTestOptions) => {
  const site = fakeSite(options);
  const waits: number[] = [];
  const pace: Pace = {
    attempts: 3,
    delayMs: 1000,
    sleep: (ms) => {
      waits.push(ms);
      return Promise.resolve();
    },
  };
  const replies = firstPages?.replies.values();
  const client = createSiteClient("https://site.example", async (request) => {
    const path = new URL(request.url).pathname;
    if (request.method === "GET" && path === firstPages?.path) {
      const reply = replies?.next().value;
      if (reply) return reply();
    }
    const response = await site.send(request);
    if (request.method === "POST" && path === lostPost) {
      throw new TypeError("Connection lost after the write");
    }
    return response;
  });
  const result = await configureSite(client, PLAN, pace);
  return {
    posts: site.calls.filter((call) => call.startsWith("POST")),
    result,
    waits,
  };
};

/** What a run gave: the requests that changed the site, the answer, and how
 * long it waited. */
type Outcome = {
  posts: string[];
  result: { error: string; ok: false } | { ok: true; value: string[] };
  waits: number[];
};

/** A run against a site in some state: its name, the state, and what comes
 * out. Every value is exact. */
/* jscpd:ignore-start -- static data, not code */
const OUTCOMES: [name: string, options: SiteTestOptions, expected: Outcome][] =
  [
    [
      "sets up a new site, signs in, and saves each provider in order",
      {},
      {
        posts: [
          "POST /setup/",
          "POST /admin/login",
          "POST /admin/settings/payment-provider",
          "POST /admin/settings/sumup",
          "POST /admin/settings/payment-provider",
          "POST /admin/settings/square",
        ],
        result: {
          ok: true,
          value: [
            "Setup completed.",
            "sumup configured.",
            "square configured.",
          ],
        },
        waits: [],
      },
    ],
    [
      "leaves a site that is already set up as it is",
      { setupAnswers: [302] },
      {
        posts: [],
        result: {
          ok: true,
          value: ["Setup was already complete, so the site was left as it is."],
        },
        waits: [],
      },
    ],
    [
      "waits through startup at both pages without a second setup or login",
      {
        firstPages: {
          path: "/admin/",
          replies: [
            () => htmlPage(notActivatedPageMeta()),
            () => htmlPage("Unavailable", 503),
          ],
        },
        setupAnswers: [400, 404, 200],
      },
      {
        posts: [
          "POST /setup/",
          "POST /admin/login",
          "POST /admin/settings/payment-provider",
          "POST /admin/settings/sumup",
          "POST /admin/settings/payment-provider",
          "POST /admin/settings/square",
        ],
        result: {
          ok: true,
          value: [
            "Setup completed.",
            "sumup configured.",
            "square configured.",
          ],
        },
        waits: [1000, 1000, 1000, 1000],
      },
    ],
    [
      "waits while the site cannot be reached",
      { breakFirst: 2 },
      {
        posts: [
          "POST /setup/",
          "POST /admin/login",
          "POST /admin/settings/payment-provider",
          "POST /admin/settings/sumup",
          "POST /admin/settings/payment-provider",
          "POST /admin/settings/square",
        ],
        result: {
          ok: true,
          value: [
            "Setup completed.",
            "sumup configured.",
            "square configured.",
          ],
        },
        waits: [1000, 1000],
      },
    ],
    [
      "gives up with the last status when the site never answers",
      { setupAnswers: [503] },
      {
        posts: [],
        result: {
          error:
            "GET /setup/ failed. The site answered 503. The check stopped after 3 attempts.",
          ok: false,
        },
        waits: [1000, 1000],
      },
    ],
    [
      "gives up with the network error when the site is never reached",
      { breakFirst: 9 },
      {
        posts: [],
        result: {
          error:
            "GET /setup/ failed. The site gave no answer. The check stopped after 3 attempts.",
          ok: false,
        },
        waits: [1000, 1000],
      },
    ],
    [
      "stops when the setup page answers with an unexpected status",
      { setupAnswers: [418] },
      {
        posts: [],
        result: {
          error: "GET /setup/ failed. The site answered 418.",
          ok: false,
        },
        waits: [],
      },
    ],
    [
      "stops when the setup is refused",
      { setupRefused: true },
      {
        posts: ["POST /setup/"],
        result: {
          error: "Setup was refused. The site answered 302 to /setup/.",
          ok: false,
        },
        waits: [],
      },
    ],
    [
      "stops when the owner login is refused",
      { loginRefused: true },
      {
        posts: ["POST /setup/", "POST /admin/login"],
        result: {
          error:
            "Setup completed. No payment provider was configured. The owner login was refused. The site answered 302 to /admin/login.",
          ok: false,
        },
        waits: [],
      },
    ],
    [
      "stops when a refused login answers with a page and no redirect",
      { loginRefusedWithPage: true },
      {
        posts: ["POST /setup/", "POST /admin/login"],
        result: {
          error:
            "Setup completed. No payment provider was configured. The owner login was refused. The site answered 200.",
          ok: false,
        },
        waits: [],
      },
    ],
    [
      "reads the reason from the page when a save answers with no redirect",
      { invalidSave: "sumup" },
      {
        posts: [
          "POST /setup/",
          "POST /admin/login",
          "POST /admin/settings/payment-provider",
          "POST /admin/settings/sumup",
        ],
        result: {
          error:
            "Saving sumup was refused. The site answered 400: Key rejected.",
          ok: false,
        },
        waits: [],
      },
    ],
    [
      "names the reason when the site refuses to choose a provider",
      { refuseSelect: "sumup" },
      {
        posts: [
          "POST /setup/",
          "POST /admin/login",
          "POST /admin/settings/payment-provider",
        ],
        result: {
          error:
            "Choosing sumup was refused. The site answered 302 to /admin/settings/payment: Choose the provider for existing payments.",
          ok: false,
        },
        waits: [],
      },
    ],
    [
      "names the reason when the site refuses to save a provider",
      { refuseSave: "square" },
      {
        posts: [
          "POST /setup/",
          "POST /admin/login",
          "POST /admin/settings/payment-provider",
          "POST /admin/settings/sumup",
          "POST /admin/settings/payment-provider",
          "POST /admin/settings/square",
        ],
        result: {
          error:
            "Saving square was refused. The site answered 302 to /admin/settings/payment: Key rejected.",
          ok: false,
        },
        waits: [],
      },
    ],
    [
      "stops when a save gives no reason and no test button",
      { silentSave: "sumup" },
      {
        posts: [
          "POST /setup/",
          "POST /admin/login",
          "POST /admin/settings/payment-provider",
          "POST /admin/settings/sumup",
        ],
        result: {
          error:
            "Saving sumup was refused. The site answered 302 to /admin/settings/payment.",
          ok: false,
        },
        waits: [],
      },
    ],
  ];
/* jscpd:ignore-end */

describe("configureSite", () => {
  it("does not create an owner if the setup redirect names another page", async () => {
    const result = await run({
      firstPages: {
        path: "/setup/",
        replies: [() => redirect("/read-only?token=private")],
      },
    });
    expect(result).toEqual({
      posts: [],
      result: {
        error: "GET /setup/ failed. The site answered 302 to /read-only.",
        ok: false,
      },
      waits: [],
    });
  });

  it("does not accept an unknown login page or expose its contents", async () => {
    const result = await run({
      firstPages: {
        path: "/admin/",
        replies: [() => htmlPage("<p>private</p>")],
      },
    });
    expect(result).toEqual({
      posts: ["POST /setup/"],
      result: {
        error:
          "Setup completed. No payment provider was configured. GET /admin/ answered 200 without the form for /admin/login.",
        ok: false,
      },
      waits: [],
    });
  });

  it("reports a persistent startup error without a setup write", async () => {
    expect(await run({ setupAnswers: [400] })).toEqual({
      posts: [],
      result: {
        error:
          "GET /setup/ failed. The site answered 400. The check stopped after 3 attempts.",
        ok: false,
      },
      waits: [1000, 1000],
    });
  });

  it("does not follow an external redirect or disclose its credentials", async () => {
    const result = await run({
      firstPages: {
        path: "/admin/",
        replies: [() => redirect("https://user:pass@example.org/private")],
      },
    });
    expect(result).toEqual({
      posts: ["POST /setup/"],
      result: {
        error:
          "Setup completed. No payment provider was configured. GET /admin/ failed. The site answered 302 to [redacted].",
        ok: false,
      },
      waits: [],
    });
  });

  it("does not repeat a login if the reply is lost after the write", async () => {
    expect(await run({ lostPost: "/admin/login" })).toEqual({
      posts: ["POST /setup/", "POST /admin/login"],
      result: {
        error:
          "Setup completed. No payment provider was configured. POST /admin/login failed. The site gave no answer.",
        ok: false,
      },
      waits: [],
    });
  });

  for (const [name, options, expected] of OUTCOMES) {
    it(name, async () => {
      expect(await run(options)).toEqual(expected);
    });
  }
});
