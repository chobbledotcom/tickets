import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  PREVIEW_ATTENDEES,
  PREVIEW_CATEGORIES,
  PREVIEW_REVIEW,
} from "#scripts/preview/fixtures.ts";
import {
  PREVIEW_USAGE,
  type PreviewIo,
  runPreview,
} from "#scripts/preview/run.ts";
import { createSiteClient } from "#scripts/preview/site-client.ts";
import {
  PREVIEW_STOCK_ITEMS,
  PREVIEW_STOCK_LOCATIONS,
} from "#scripts/preview/stock-fixtures.ts";
import { planStatusTrail } from "#scripts/preview/warehouse.ts";
import { serviceExamples } from "#shared/admin-api-example/service-fixtures.ts";
import { itemAt } from "#shared/required-value.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import { fakeBunny } from "./fake-bunny.ts";
import { type FakeSeedOptions, fakeSeedSite } from "./fake-seed-site.ts";
import { fakeSite } from "./fake-site.ts";
import { fakeStripe } from "./fake-stripe.ts";

/* jscpd:ignore-start -- static data, not code */
const ENV: Record<string, string> = {
  BUNNY_ACCESS_KEY: "staging-key",
  HOST_EMAIL_API_KEY: "mail-key",
  HOST_EMAIL_FROM_ADDRESS: "tickets@example.com",
  HOST_EMAIL_PROVIDER: "resend",
  PREVIEW_OWNER_PASSWORD: "owner-password",
  PREVIEW_OWNER_USERNAME: "owner",
  SQUARE_ACCESS_TOKEN: "EAAAsandbox",
  SQUARE_LOCATION_ID: "LOC1",
  STAGING_STORAGE_ZONE_KEY: "zone-key",
  STAGING_STORAGE_ZONE_NAME: "staging-zone",
  STRIPE_SECRET_KEY: "sk_test_x",
  SUMUP_API_KEY: "sumup-key",
  SUMUP_MERCHANT_CODE: "MCODE",
};
/* jscpd:ignore-end */

/** The fake accounts and sites that one run talks to. */
type Services = {
  bunny?: ReturnType<typeof fakeBunny>;
  site?: { send: (request: Request) => Promise<Response> };
  stripe?: ReturnType<typeof fakeStripe>;
};

const harness = (
  args: string[],
  env: Record<string, string | undefined> = ENV,
  {
    bunny = fakeBunny(),
    site = fakeSite(),
    stripe = fakeStripe(),
  }: Services = {},
) => {
  const out: string[] = [];
  const err: string[] = [];
  const reads: string[] = [];
  const sent: string[] = [];
  const io: PreviewIo = {
    args,
    fetchText: (url, init) =>
      (url.startsWith("https://api.stripe.com") ? stripe : bunny).fetchText(
        url,
        init,
      ),
    getEnv: (key) => env[key],
    newEncryptionKey: () => "encryption-key",
    newScheduledTaskKey: () => "task-key",
    readTextFile: (path) => {
      reads.push(path);
      return Promise.resolve("bundle code");
    },
    send: (request) => {
      sent.push(request.url);
      return site.send(request);
    },
    sleep: () => Promise.resolve(),
    stderr: (line) => err.push(line),
    stdout: (line) => out.push(line),
  };
  return { bunny, err, io, out, reads, sent, stripe };
};

describe("runPreview", () => {
  describe("usage", () => {
    const bad: [string, string[]][] = [
      ["no arguments", []],
      ["an unknown command", ["deploy", "branch"]],
      ["ensure with no bundle file", ["ensure", "branch"]],
      ["ensure with a blank bundle file", ["ensure", "branch", " "]],
      ["ensure with an extra argument", ["ensure", "branch", "b.ts", "x"]],
      ["a blank branch", ["remove", " "]],
      ["remove with a bundle file", ["remove", "branch", "b.ts"]],
      ["configure with no address", ["configure"]],
      ["configure with an extra argument", ["configure", "https://s.x", "y"]],
      ["seed with no address", ["seed"]],
      ["seed with an extra argument", ["seed", "https://s.x", "y"]],
    ];

    for (const [label, args] of bad) {
      it(`refuses ${label}`, async () => {
        const { err, io } = harness(args);

        expect(await runPreview(io)).toBe(1);
        expect(err).toEqual([PREVIEW_USAGE]);
      });
    }
  });

  it("needs the account key", async () => {
    const { err, io } = harness(["remove", "branch"], {});

    expect(await runPreview(io)).toBe(1);
    expect(err).toEqual([
      "BUNNY_ACCESS_KEY is required (BUNNY_API_KEY also works).",
    ]);
  });

  describe("ensure", () => {
    it("prints the output lines for the workflow and nothing else on stdout", async () => {
      const { bunny, io, out, reads } = harness([
        "ensure",
        "fix/a",
        "bundle.ts",
      ]);

      expect(await runPreview(io)).toBe(0);
      expect(out).toEqual([
        "script_id=1",
        "site_url=https://site-1.b-cdn.net",
        "published=true",
      ]);
      expect(reads).toEqual(["bundle.ts"]);
      expect(bunny.scripts.get(1)?.code).toBe("bundle code");
      const secrets = bunny.scripts.get(1)?.secrets;
      expect(
        ["DB_ENCRYPTION_KEY", "SCHEDULED_TASK_KEY", "BUNNY_API_KEY"].map(
          (name) => secrets?.get(name),
        ),
      ).toEqual(["encryption-key", "task-key", "staging-key"]);
    });

    it("names the preview and says whether it published", async () => {
      const { err, io } = harness(["ensure", "fix/a", "bundle.ts"]);

      await runPreview(io);

      expect(err).toHaveLength(1);
      expect(err[0]).toMatch(
        /^Preview "Tickets - preview-fix-a-[0-9a-f]{6}" is ready\. This run published the code\.$/,
      );
    });

    it("says when the caller must deploy the code", async () => {
      const bunny = fakeBunny();
      const first = harness(["ensure", "fix/a", "bundle.ts"], ENV, { bunny });
      await runPreview(first.io);
      const second = harness(["ensure", "fix/a", "bundle.ts"], ENV, { bunny });

      expect(await runPreview(second.io)).toBe(0);
      expect(second.out).toContain("published=false");
      expect(second.err[0]).toContain("did not publish the code");
    });

    it("never prints a secret value", async () => {
      const { err, io, out } = harness(["ensure", "fix/a", "bundle.ts"]);

      await runPreview(io);

      const printed = [...out, ...err].join("\n");
      for (const secret of [
        "staging-key",
        "mail-key",
        "zone-key",
        "encryption-key",
      ]) {
        expect(printed).not.toContain(secret);
      }
    });

    it("fails before any Bunny call when a copied secret is missing", async () => {
      const { bunny, err, io } = harness(["ensure", "b", "bundle.ts"], {
        ...ENV,
        HOST_EMAIL_API_KEY: undefined,
      });

      expect(await runPreview(io)).toBe(1);
      expect(err).toEqual([
        "Set these secrets for the preview: HOST_EMAIL_API_KEY.",
      ]);
      expect(bunny.calls).toEqual([]);
    });
  });

  describe("remove", () => {
    it("deletes the preview of the branch and says what it deleted", async () => {
      const bunny = fakeBunny();
      await runPreview(harness(["ensure", "fix/a", "b.ts"], ENV, { bunny }).io);
      const { err, io, out } = harness(["remove", "fix/a"], ENV, { bunny });

      expect(await runPreview(io)).toBe(0);
      expect(out).toEqual([]);
      expect(err[0]).toMatch(
        /^Deleted preview "Tickets - preview-fix-a-[0-9a-f]{6}": script 1, pull zone 1001, database db-2\.$/,
      );
      expect(bunny.scripts.size).toBe(0);
    });

    it("succeeds when there is nothing to delete", async () => {
      const { err, io } = harness(["remove", "fix/a"]);

      expect(await runPreview(io)).toBe(0);
      expect(err[0]).toMatch(/does not exist\. Nothing to delete\.$/);
    });

    it("deletes the Stripe webhooks of the site, and no others", async () => {
      const bunny = fakeBunny();
      await runPreview(harness(["ensure", "fix/a", "b.ts"], ENV, { bunny }).io);
      const stripe = fakeStripe([
        "https://site-1.b-cdn.net/payment/webhook",
        "https://other.b-cdn.net/payment/webhook",
      ]);
      const { err, io } = harness(["remove", "fix/a"], ENV, { bunny, stripe });

      expect(await runPreview(io)).toBe(0);
      expect(err[0]).toMatch(
        /: Stripe webhook we_1, script 1, pull zone 1001, database db-2\.$/,
      );
      expect([...stripe.endpoints.values()]).toEqual([
        "https://other.b-cdn.net/payment/webhook",
      ]);
      expect(
        stripe.calls.every((call) => call.auth === "Bearer sk_test_x"),
      ).toBe(true);
    });

    it("needs the Stripe key, before it deletes anything", async () => {
      const bunny = fakeBunny();
      await runPreview(harness(["ensure", "fix/a", "b.ts"], ENV, { bunny }).io);
      const { err, io } = harness(
        ["remove", "fix/a"],
        { ...ENV, STRIPE_SECRET_KEY: undefined },
        { bunny },
      );

      expect(await runPreview(io)).toBe(1);
      expect(err).toEqual([
        "Set these secrets for the preview: STRIPE_SECRET_KEY.",
      ]);
      expect(bunny.scripts.size).toBe(1);
    });
  });

  describe("configure", () => {
    it("sets up the site at its stable address, and needs no Bunny key", async () => {
      const { err, io, out, sent } = harness(
        ["configure", "https://site-1.bunny.run"],
        { ...ENV, BUNNY_ACCESS_KEY: undefined },
      );

      expect(await runPreview(io)).toBe(0);
      expect(out).toEqual([]);
      expect(err).toEqual([
        "Setup completed.\nsumup configured.\nsquare configured.\nstripe configured.",
      ]);
      expect(sent[0]).toBe("https://site-1.b-cdn.net/setup/");
    });

    it("names the secrets that the setup misses", async () => {
      const { err, io, sent } = harness(
        ["configure", "https://site-1.bunny.run"],
        {
          ...ENV,
          PREVIEW_OWNER_PASSWORD: undefined,
        },
      );

      expect(await runPreview(io)).toBe(1);
      expect(err).toEqual([
        "Set these secrets for the preview: PREVIEW_OWNER_PASSWORD.",
      ]);
      expect(sent).toEqual([]);
    });

    it("fails with the reason when the site never answers", async () => {
      const { err, io } = harness(
        ["configure", "https://site-1.bunny.run"],
        ENV,
        { site: fakeSite({ setupAnswers: [503] }) },
      );

      expect(await runPreview(io)).toBe(1);
      expect(err).toEqual([
        "The site gave no answer after 18 tries (status 503).",
      ]);
    });
  });

  describe("seed", () => {
    it("needs the owner login", async () => {
      const { err, io, sent } = harness(["seed", "https://site-1.bunny.run"], {
        ...ENV,
        PREVIEW_OWNER_PASSWORD: undefined,
      });

      expect(await runPreview(io)).toBe(1);
      expect(err).toEqual([
        "Set these secrets for the preview: PREVIEW_OWNER_PASSWORD.",
      ]);
      expect(sent).toEqual([]);
    });

    it("adds the example records and prints what it did", async () => {
      const site = fakeSeedSite();
      const { err, io } = harness(["seed", "https://site-1.bunny.run"], ENV, {
        site,
      });

      expect(await runPreview(io)).toBe(0);
      expect(err).toHaveLength(1);
      expect(err[0]).toContain(
        `Category ${PREVIEW_CATEGORIES[0].name} created.`,
      );
      expect(err[0]).toContain("Listings page set.");
      expect(err[0]).toContain("About page created.");
      expect(err[0]).toContain(
        `Customer ${PREVIEW_ATTENDEES[0].name} created.`,
      );
      expect(err[0]).toContain(
        `Review ${PREVIEW_REVIEW.name} created with both links.`,
      );
      expect(err[0]).toContain(
        `Location ${PREVIEW_STOCK_LOCATIONS[0].path} created.`,
      );
      const firstItem = PREVIEW_STOCK_ITEMS[0];
      expect(err[0]).toContain(
        `Stock item ${firstItem.body.sku} created and set to ${planStatusTrail(STOCK_SYSTEM.machines.item, firstItem.events).status}.`,
      );
      const second = itemAt(site.listings, 1, "Missing second listing");
      for (const { event } of serviceExamples(second.id)) {
        expect(err[0]).toContain(`Service event ${event.name} created.`);
      }
    });

    it("reports every incomplete stock example without repeating status moves", async () => {
      const options: FakeSeedOptions = { refuseTransition: "item" };
      const site = fakeSeedSite(options);
      const url = "https://site-1.bunny.run";
      const { err, io } = harness(["seed", url], ENV, { site });
      expect(await runPreview(io)).toBe(1);
      expect(err).toEqual(["PA-01: item transition refused (status 409)"]);

      Object.assign(options, { refuseTransition: undefined });
      const speaker = site.items[0]!;
      const move = await createSiteClient(url, site.send).json(
        "POST",
        `/api/admin/stock-items/${speaker.id}/transition`,
        { event: "report_missing", revision: 1 },
      );
      expect(move.status).toBe(200);
      expect(await runPreview(io)).toBe(0);
      const differences = [
        ["Location WH1/A/B01", "active", "full"],
        ["Location WH1/Q01", "active", "quarantine"],
        ["Stock item PA-01", "missing", "checked_out"],
        ["Stock item AMP-01", "available", "maintenance"],
        ["Stock item STND-01", "available", "in_transit"],
        ["Stock item MIC-03", "available", "damaged"],
        ["Stock item PA-04", "available", "maintenance"],
        ["Stock item LED-04", "available", "maintenance"],
      ];
      const lines = err[1]!.split("\n");
      expect(lines.filter((line) => line.startsWith("Warning:"))).toEqual(
        differences.map(
          ([record, actual, expected]) =>
            `Warning: ${record} kept status ${actual}. The example needs ${expected}. To match the example, set the status in the warehouse.`,
        ),
      );
      expect(site.transitions).toEqual([
        { event: "report_missing", id: speaker.id, kind: "item" },
      ]);
      expect(speaker).toMatchObject({ revision: 2, status: "missing" });

      // A retired record cannot open again, so the warning names the delete.
      const bench = site.locations.find(({ code }) => code === "Q01")!;
      const retired = await createSiteClient(url, site.send).json(
        "POST",
        `/api/admin/stock-locations/${bench.id}/transition`,
        { event: "retire", revision: 1 },
      );
      expect(retired.status).toBe(200);
      const cables = site.items.find(({ sku }) => sku === "CBL-XLR")!;
      const retiredCables = await createSiteClient(url, site.send).json(
        "POST",
        `/api/admin/stock-items/${cables.id}/transition`,
        { event: "retire", revision: 1 },
      );
      expect(retiredCables.status).toBe(200);
      // single-assignment-ignore: test clears links to match a retired item
      site.listingLinks.splice(
        0,
        site.listingLinks.length,
        ...site.listingLinks.filter((link) => link.stock_item_id !== cables.id),
      );
      // single-assignment-ignore: test clears links to match a retired item
      site.kitLinks.splice(
        0,
        site.kitLinks.length,
        ...site.kitLinks.filter((link) => link.accessory_item_id !== cables.id),
      );
      expect(await runPreview(io)).toBe(0);
      const retiredWarnings = err[2]!
        .split("\n")
        .filter((line) => line.startsWith("Warning:"));
      expect(retiredWarnings).toContain(
        "Warning: Location WH1/Q01 is retired. Delete the record in the warehouse. The next deploy creates it again.",
      );
      expect(retiredWarnings).toContain(
        "Warning: Stock item CBL-XLR is retired. Delete the record in the warehouse. The next deploy creates it again.",
      );
      expect(retiredWarnings).toContain(
        "Warning: Listing link CBL-XLR -> Big Show skipped while a stock item is retired.",
      );
      expect(retiredWarnings).toContain(
        "Warning: Kit link PA-01 -> CBL-XLR skipped while a stock item is retired.",
      );
      expect(site.transitions).toEqual([
        { event: "report_missing", id: speaker.id, kind: "item" },
        { event: "retire", id: bench.id, kind: "location" },
        { event: "retire", id: cables.id, kind: "item" },
      ]);
    });
  });

  for (const args of [
    ["ensure", "b", "bundle.ts"],
    ["remove", "b"],
  ]) {
    it(`${args[0]} fails with the Bunny error`, async () => {
      const { err, io } = harness(args, ENV, {
        bunny: fakeBunny({ fails: { "GET /compute/script": 401 } }),
      });

      expect(await runPreview(io)).toBe(1);
      expect(err).toEqual(["List scripts failed (401): boom"]);
    });
  }
});
