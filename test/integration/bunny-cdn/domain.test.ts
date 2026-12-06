import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { afterEach, beforeEach, it as test } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import { FakeTime } from "@std/testing/time";
import {
  bunnyCdnApi,
  checkSubdomainAvailable,
  registerBunnySubdomain,
} from "#shared/bunny-cdn.ts";
import { buildSubdomainRecordName } from "#shared/bunny-dns.ts";
import {
  resetEffectiveDomain,
  setEffectiveDomainForTest,
} from "#shared/config.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { stubFetch } from "#test-utils/fetch-stub.ts";
import { withMockBunnyCdnApi } from "#test-utils/mocks.ts";

const ok204 = () => new Response(null, { status: 204 });

/** Register the standard test subdomain under a 204 fetch stub, asserting the
 * canonical success result. */
const registerMyListingOk = async (): Promise<void> => {
  using _fetch = stubFetch(ok204());
  expect(await registerBunnySubdomain("mylisting")).toEqual({
    fullDomain: "mylisting.tickets.example.com",
    ok: true,
  });
};

describeWithEnv(
  "buildSubdomainRecordName",
  { env: { BUNNY_DNS_SUBDOMAIN_SUFFIX: ".tickets" } },
  () => {
    test("appends suffix to subdomain", () => {
      expect(buildSubdomainRecordName("mylisting")).toBe("mylisting.tickets");
    });
  },
);

describeWithEnv(
  "buildSubdomainRecordName without suffix",
  { env: { BUNNY_DNS_SUBDOMAIN_SUFFIX: undefined } },
  () => {
    test("returns subdomain as-is when no suffix configured", () => {
      expect(buildSubdomainRecordName("mylisting")).toBe("mylisting");
    });
  },
);

describeWithEnv(
  "validateCustomDomain",
  { env: { BUNNY_API_KEY: "test-bunny-key", BUNNY_SCRIPT_ID: "99" } },
  () => {
    beforeEach(() => setEffectiveDomainForTest("mysite.bunny.run"));
    afterEach(() => resetEffectiveDomain());

    const fixedPullZone = {
      findPullZoneId: () => Promise.resolve({ id: 12345, ok: true as const }),
    };

    const validateWith = async (...responses: [Response, ...Response[]]) => {
      let calls = 0;
      let result: Awaited<ReturnType<typeof bunnyCdnApi.validateCustomDomain>>;
      await withMockBunnyCdnApi(fixedPullZone, async () => {
        using fetchStub = stubFetch(...responses);
        result = await bunnyCdnApi.validateCustomDomain("cdn.example.com");
        calls = fetchStub.calls.length;
      });
      return { calls, result: result! };
    };

    test("returns ok when all API calls succeed", async () => {
      expect((await validateWith(ok204())).result).toEqual({ ok: true });
    });

    test("returns error when findPullZoneId fails", async () => {
      const error = {
        error: "Edge script 99 has no linked pull zones",
        ok: false as const,
      };
      await withMockBunnyCdnApi(
        { findPullZoneId: () => Promise.resolve(error) },
        async () => {
          expect(
            await bunnyCdnApi.validateCustomDomain("cdn.example.com"),
          ).toEqual(error);
        },
      );
    });

    test("returns error when addHostname fails", async () => {
      const { result } = await validateWith(
        new Response("Hostname already exists", { status: 400 }),
      );
      expect(result).toEqual({
        error: "Add hostname failed (400): Hostname already exists",
        ok: false,
      });
    });

    test("extracts errorKey from JSON error response", async () => {
      const jsonBody = JSON.stringify({
        ErrorKey: "pullzone.some_other_error",
        Message: "Something went wrong.",
      });
      const { result } = await validateWith(
        new Response(jsonBody, { status: 400 }),
      );
      expect(result).toEqual({
        error: "Add hostname failed (400): Something went wrong.",
        errorKey: "pullzone.some_other_error",
        ok: false,
      });
    });

    test("treats hostname_already_registered as success and continues", async () => {
      const jsonBody = JSON.stringify({
        ErrorKey: "pullzone.hostname_already_registered",
        Message: "The hostname is already registered.",
      });
      const { calls, result } = await validateWith(
        new Response(jsonBody, { status: 400 }),
        ok204(),
        ok204(),
      );
      expect(result).toEqual({ ok: true });
      expect(calls).toBe(3);
    });

    test("stops on addHostname failure without calling subsequent APIs", async () => {
      const { calls } = await validateWith(
        new Response("Bad request", { status: 400 }),
      );
      expect(calls).toBe(1);
    });

    test("returns error when loadFreeCertificate fails", async () => {
      const { calls, result } = await validateWith(
        ok204(),
        new Response("Certificate error", { status: 400 }),
      );
      expect(result).toEqual({
        error: "Load free certificate failed (400): Certificate error",
        ok: false,
      });
      expect(calls).toBe(2);
    });

    test("returns error when setForceSSL fails", async () => {
      const { result } = await validateWith(
        ok204(),
        ok204(),
        new Response("SSL error", { status: 500 }),
      );
      expect(result).toEqual({
        error: "Set force SSL failed (500): SSL error",
        ok: false,
      });
    });
  },
);

describeWithEnv(
  "getDnsZone",
  { env: { BUNNY_API_KEY: "test-key", BUNNY_DNS_ZONE_ID: "42" } },
  () => {
    test("returns zone data on success", async () => {
      const zone = {
        Domain: "example.com",
        Id: 42,
        Records: [{ Id: 1, Name: "existing", Type: 2, Value: "target.com" }],
      };
      using _fetch = stubFetch(new Response(JSON.stringify(zone)));
      expect(await bunnyCdnApi.getDnsZone()).toEqual({ ok: true, zone });
    });

    test("returns error when API fails", async () => {
      using _fetch = stubFetch(new Response("Not found", { status: 404 }));
      expect(await bunnyCdnApi.getDnsZone()).toEqual({
        error: "Get DNS zone failed (404): Not found",
        ok: false,
      });
    });
  },
);

const mockDnsZone = (names: string[]) => ({
  getDnsZone: () =>
    Promise.resolve({
      ok: true as const,
      zone: {
        Domain: "example.com",
        Id: 42,
        Records: names.map((Name, Id) => ({
          Id,
          Name,
          Type: 2,
          Value: "target.com",
        })),
      },
    }),
});

const expectAvailability = (
  overrides: Partial<typeof bunnyCdnApi>,
  expected: Awaited<ReturnType<typeof checkSubdomainAvailable>>,
) =>
  withMockBunnyCdnApi(overrides, async () => {
    expect(await checkSubdomainAvailable("mylisting")).toEqual(expected);
  });

describeWithEnv(
  "checkSubdomainAvailable",
  {
    env: {
      BUNNY_API_KEY: "test-key",
      BUNNY_DNS_SUBDOMAIN_SUFFIX: ".tickets",
      BUNNY_DNS_ZONE_ID: "42",
    },
  },
  () => {
    test("returns available when no matching record exists", () =>
      expectAvailability(mockDnsZone(["other.tickets"]), {
        available: true,
        fullDomain: "mylisting.tickets.example.com",
        ok: true,
      }));

    test("returns not available when matching record exists", () =>
      expectAvailability(mockDnsZone(["mylisting.tickets"]), {
        available: false,
        fullDomain: "mylisting.tickets.example.com",
        ok: true,
      }));

    test("returns error when getDnsZone fails", () =>
      expectAvailability(
        {
          getDnsZone: () =>
            Promise.resolve({ error: "API error", ok: false as const }),
        },
        { error: "API error", ok: false },
      ));
  },
);

describeWithEnv(
  "checkSubdomainAvailable without suffix",
  {
    env: {
      BUNNY_API_KEY: "test-key",
      BUNNY_DNS_SUBDOMAIN_SUFFIX: undefined,
      BUNNY_DNS_ZONE_ID: "42",
    },
  },
  () => {
    test("uses subdomain as record name when suffix is unset", () =>
      expectAvailability(mockDnsZone([]), {
        available: true,
        fullDomain: "mylisting.example.com",
        ok: true,
      }));
  },
);

describeWithEnv(
  "deleteDnsRecord",
  { env: { BUNNY_API_KEY: "test-key", BUNNY_DNS_ZONE_ID: "42" } },
  () => {
    test("sends DELETE request and returns ok", async () => {
      using fetchStub = stubFetch(ok204());
      expect(await bunnyCdnApi.deleteDnsRecord("42", 999)).toEqual({
        ok: true,
      });
      expect(fetchStub.calls).toHaveLength(1);
      assertStringIncludes(
        String(fetchStub.calls[0]!.args[0]),
        "/dnszone/42/records/999",
      );
      expect((fetchStub.calls[0]!.args[1] as RequestInit).method).toBe(
        "DELETE",
      );
    });

    test("returns error when API fails", async () => {
      using _fetch = stubFetch(new Response("Not found", { status: 404 }));
      expect(await bunnyCdnApi.deleteDnsRecord("42", 999)).toEqual({
        error: "Delete DNS record failed (404): Not found",
        ok: false,
      });
    });
  },
);

describeWithEnv(
  "registerBunnySubdomain",
  {
    env: {
      BUNNY_API_KEY: "test-key",
      BUNNY_DNS_SUBDOMAIN_SUFFIX: ".tickets",
      BUNNY_DNS_ZONE_ID: "42",
    },
  },
  () => {
    const availableMock = {
      checkSubdomainAvailable: () =>
        Promise.resolve({
          available: true,
          fullDomain: "mylisting.tickets.example.com",
          ok: true as const,
        }),
      getCdnHostname: () =>
        Promise.resolve({
          hostname: "mysite.b-cdn.net",
          ok: true as const,
        }),
    };

    const withNoDelay = (
      overrides: Partial<typeof bunnyCdnApi>,
      body: () => Promise<void>,
    ) =>
      withMockBunnyCdnApi(
        { ...availableMock, delay: () => Promise.resolve(), ...overrides },
        body,
      );

    const expectRegisterError = (
      overrides: Partial<typeof bunnyCdnApi>,
      expected: string,
      response?: Response,
    ) =>
      withMockBunnyCdnApi({ ...availableMock, ...overrides }, async () => {
        using _fetch = response
          ? stubFetch(response)
          : { [Symbol.dispose]() {} };
        expect(await registerBunnySubdomain("mylisting")).toEqual({
          error: expected,
          ok: false,
        });
      });

    test("returns error when availability check fails", () =>
      expectRegisterError(
        {
          checkSubdomainAvailable: () =>
            Promise.resolve({ error: "DNS zone error", ok: false as const }),
        },
        "DNS zone error",
      ));

    test("returns error when subdomain is taken", () =>
      expectRegisterError(
        {
          checkSubdomainAvailable: () =>
            Promise.resolve({
              available: false,
              fullDomain: "mylisting.tickets.example.com",
              ok: true as const,
            }),
        },
        'Subdomain "mylisting" is already taken',
      ));

    test("creates CNAME record and registers with CDN on success", () =>
      withNoDelay(
        { validateCustomDomain: () => Promise.resolve({ ok: true as const }) },
        async () => {
          using fetchStub = stubFetch(ok204());
          expect(await registerBunnySubdomain("mylisting")).toEqual({
            fullDomain: "mylisting.tickets.example.com",
            ok: true,
          });
          expect(fetchStub.calls).toHaveLength(1);
          assertStringIncludes(
            String(fetchStub.calls[0]!.args[0]),
            "/dnszone/42/records",
          );
          expect(
            JSON.parse(
              (fetchStub.calls[0]!.args[1] as RequestInit).body as string,
            ),
          ).toEqual({
            Name: "mylisting.tickets",
            Ttl: 300,
            Type: 2,
            Value: "mysite.b-cdn.net",
          });
        },
      ));

    test("returns error when CDN hostname lookup fails", () =>
      expectRegisterError(
        {
          getCdnHostname: () =>
            Promise.resolve({ error: "No pull zones", ok: false as const }),
        },
        "No pull zones",
      ));

    test("returns error when DNS record creation fails", () =>
      expectRegisterError(
        {},
        "Add DNS CNAME record failed (500): DNS error",
        new Response("DNS error", { status: 500 }),
      ));

    test("retries certificate loading and succeeds after DNS propagation", async () => {
      const fail = {
        error: "Not pointing to our servers",
        ok: false as const,
      };
      const replies = [fail, fail, { ok: true as const }].values();
      const validate = spy(() => Promise.resolve(replies.next().value!));
      await withNoDelay({ validateCustomDomain: validate }, async () => {
        await registerMyListingOk();
        expect(validate.calls).toHaveLength(3);
      });
    });

    test("cleans up DNS record after all retries fail", async () => {
      const validate = spy(() =>
        Promise.resolve({ error: "SSL failed", ok: false as const }),
      );
      const del = spy((_zoneId: string, _recordId: number) =>
        Promise.resolve({ ok: true as const }),
      );
      await withNoDelay(
        { deleteDnsRecord: del, validateCustomDomain: validate },
        async () => {
          using _fetch = stubFetch(new Response(JSON.stringify({ Id: 999 })));
          expect(await registerBunnySubdomain("mylisting")).toEqual({
            error: "SSL failed",
            ok: false,
          });
          expect(validate.calls).toHaveLength(5);
          expect(del.calls[0]?.args[1]).toBe(999);
        },
      );
    });

    test("skips DNS cleanup when response has no record ID", async () => {
      const del = spy(() => Promise.resolve({ ok: true as const }));
      await withNoDelay(
        {
          deleteDnsRecord: del,
          validateCustomDomain: () =>
            Promise.resolve({ error: "SSL failed", ok: false as const }),
        },
        async () => {
          using _fetch = stubFetch(new Response("not json"));
          expect((await registerBunnySubdomain("mylisting")).ok).toBe(false);
          expect(del.calls).toHaveLength(0);
        },
      );
    });

    test("does not retry when first validation succeeds", async () => {
      const validate = spy(() => Promise.resolve({ ok: true as const }));
      await withNoDelay({ validateCustomDomain: validate }, async () => {
        await registerMyListingOk();
        expect(validate.calls).toHaveLength(1);
      });
    });
  },
);

describeWithEnv("delay", {}, () => {
  test("resolves after the specified time", async () => {
    using time = new FakeTime();
    let resolved = false;
    void (async () => {
      await bunnyCdnApi.delay(1000);
      resolved = true;
    })();
    time.tick(500);
    await time.runMicrotasks();
    expect(resolved).toBe(false);
    time.tick(500);
    await time.runMicrotasks();
    expect(resolved).toBe(true);
  });
});
