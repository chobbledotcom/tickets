/** The pieces every site-assignment suite shares: the plan-listing entry and
 * the renewal-tier teardown both the assignment and config tests need. */

import { expect } from "@std/expect";
import { afterEach, beforeEach } from "@std/testing/bdd";
import { type Stub, stub } from "@std/testing/mock";
import { getAllListings } from "#db/listings/records.ts";
import { builderApi } from "#features/builder/build.ts";
import { builtSites, insertBuiltSite } from "#features/built-sites/db.ts";
import { bunnyCdnApi } from "#shared/bunny/cdn.ts";
import { hostEmail } from "#shared/email/index.ts";
import {
  createTestListing,
  deactivateTestListing,
} from "#test-utils/db-helpers/listings.ts";
import { validEmail } from "#test-utils/email.ts";
import { makeTestEntry } from "#test-utils/factories.ts";
import { type FetchReply, stubFetch } from "#test-utils/fetch-stub.ts";

/** Assert exactly one site is assigned and Site B was never touched. */
export const expectOneSiteClaimed = async (): Promise<void> => {
  const { builtSites } = await import("#features/built-sites/db.ts");
  const sites = await builtSites.getAll();
  expect(sites.filter((s) => s.assignedAttendeeId !== null)).toHaveLength(1);
  expect(sites.find((s) => s.name === "Site B")!.assignedAttendeeId).toBe(null);
};

/** The two live sites every multi-site assignment test starts from. */
export const insertSitesAAndB = async (): Promise<void> => {
  await insertBuiltSite("Site A", "a.test.net", "", "", true);
  await insertBuiltSite("Site B", "b.test.net", "", "", true);
};

/** Stub the edge-secret push so the RENEWAL_URL leg fails and the rest pass. */
export const failingRenewalUrlPush = (): Stub =>
  stub(
    bunnyCdnApi,
    "setEdgeScriptSecret",
    (_scriptId: number, name: string, _value: string) =>
      name === "RENEWAL_URL"
        ? Promise.resolve({
            error: "renewal url push failed",
            ok: false as const,
          })
        : Promise.resolve({ ok: true as const }),
  );

/** Deactivate every active, hidden, purchase-only, monthly listing — the
 *  "renewal tier" set — so tests can exercise the no-qualifying-tier path. */
export const deactivateAllTierListings = async (): Promise<void> => {
  const listings = await getAllListings();
  for (const ev of listings) {
    if (ev.monthsPerUnit > 0 && ev.purchaseOnly && ev.hidden && ev.active) {
      await deactivateTestListing(ev.id);
    }
  }
};

/** Build an entry with assign_built_site for testing */
export const siteEntry = (
  overrides: {
    listingId?: number;
    listingName?: string;
    assignBuiltSite?: boolean;
    initialSiteMonths?: number;
    attendeeId?: number;
    quantity?: number;
    email?: string;
    refunded?: boolean;
  } = {},
) => {
  const initialSiteMonths = overrides.initialSiteMonths ?? 3;
  const quantity = overrides.quantity ?? 1;
  return makeTestEntry(
    {
      assignBuiltSite: overrides.assignBuiltSite ?? true,
      initialSiteMonths: initialSiteMonths,
      ...(overrides.listingId !== undefined && { id: overrides.listingId }),
      ...(overrides.listingName !== undefined && {
        name: overrides.listingName,
      }),
    },
    {
      ...(overrides.attendeeId !== undefined && { id: overrides.attendeeId }),
      ...(overrides.email !== undefined && { email: overrides.email }),
      ...(overrides.refunded !== undefined && { refunded: overrides.refunded }),
      quantity,
    },
  );
};

/** Any assignment that builds a site has broken the pool-only contract. */
export const forbidBuildDuringAssignment = (): Stub =>
  stub(builderApi, "buildSite", () => {
    throw new Error("Assignment must hand out pre-built sites, never build");
  });

export const stubEdgeSecretSuccess = (): Stub =>
  stub(bunnyCdnApi, "setEdgeScriptSecret", () =>
    Promise.resolve({ ok: true as const }),
  );

/** Keeps a deliberate error out of the test output, so the caller can
 *  read what was logged without printing it. */
export const silencedErrors = (): Stub => stub(console, "error", () => {});

/** The beforeEach/afterEach pair plus the email and flag-push assertions
 * every site-assignment suite runs on. Call once inside the suite body. */
export const setUpAssignmentSuite = () => {
  let fetchStub: Stub;
  let secretStub: Stub;

  beforeEach(async () => {
    fetchStub = stubFetch(() => new Response());
    secretStub = stubEdgeSecretSuccess();
    hostEmail.setOverride({
      apiKey: "re_test",
      fromAddress: validEmail("test@example.com"),
      provider: "resend",
    });
    await createTestListing({
      hidden: true,
      maxAttendees: 1000,
      monthsPerUnit: 1,
      purchaseOnly: true,
      unitPrice: 500,
    });
  });

  afterEach(() => {
    fetchStub.restore();
    if (!secretStub.restored) secretStub.restore();
    hostEmail.resetOverride();
  });

  /** Swap what every further fetch in this test answers, counting the calls
   * afresh — a test that first needs a failing provider and then a working
   * one swaps instead of nesting a second stub. */
  const reply = (first: FetchReply, ...following: FetchReply[]): void => {
    fetchStub.restore();
    fetchStub = stubFetch(first, ...following);
  };

  const expectFlagPushOutcome = async (
    site: string,
    expected: string,
  ): Promise<import("#features/built-sites/types.ts").BuiltSite> => {
    const all = await builtSites.getAll();
    const found = all.find((s) => s.name === site)!;
    expect(found.renewalTokenIndex).not.toBeNull();
    expect(found.readOnlyFrom).toBeTruthy();
    expect(found.readOnlyFrom.slice(0, 10)).toBe(expected);
    return found;
  };

  const expectLastEmailBody = (expected: Record<string, unknown>) => {
    expect(fetchStub.calls.length).toBe(1);
    const body = JSON.parse(fetchStub.calls[0]!.args[1].body) as Record<
      string,
      unknown
    >;
    for (const [key, value] of Object.entries(expected)) {
      expect(body[key]).toBe(value);
    }
    return body;
  };

  return {
    expectFlagPushOutcome,
    expectLastEmailBody,
    /** The stubbed resend fetch, so tests can read the calls it captured. */
    get fetchStub(): Stub {
      return fetchStub;
    },
    reply,
    get secretStub(): Stub {
      return secretStub;
    },
  };
};
