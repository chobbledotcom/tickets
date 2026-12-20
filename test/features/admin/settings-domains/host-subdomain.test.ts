import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { afterEach, it } from "@std/testing/bdd";
import { settings } from "#db/settings.ts";
import { handleRequest } from "#routes";
import {
  addressPageHtml,
  enableBunnyDns,
  expectActivityLogged,
  postSubdomain,
  requirePaymentProviderRecovery,
  subdomainCheck,
  withSubdomainCheck,
} from "#test/features/admin/settings-domains/support.ts";
import {
  expectFormError,
  expectRedirectWithFlash,
  followRedirectWithFlash,
} from "#test-utils/assertions/redirect.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withMockBunnyCdnApi } from "#test-utils/mocks.ts";
import { mockFormRequest, mockRequestWithHost } from "#test-utils/request.ts";
import {
  adminFormPost,
  testCookie,
  testCsrfToken,
} from "#test-utils/session.ts";

const PATH = "/admin/settings/host-subdomain";
const REDIRECT =
  "/admin/settings/domains?form=settings-host-subdomain#settings-host-subdomain";

describeWithEnv(
  "host subdomain settings",
  {
    db: true,
    env: {
      BUNNY_API_KEY: undefined,
      BUNNY_DNS_SUBDOMAIN_SUFFIX: undefined,
      BUNNY_DNS_ZONE_ID: undefined,
      BUNNY_SCRIPT_ID: undefined,
    },
  },
  () => {
    let restore: (() => void) | null = null;
    const enable = () => {
      restore = enableBunnyDns();
    };
    afterEach(() => {
      restore?.();
      restore = null;
    });

    it("hides the section when DNS is not configured", async () => {
      assert(
        !(await addressPageHtml()).includes('id="settings-host-subdomain"'),
      );
    });

    it("shows the section when DNS is configured", async () => {
      enable();
      const html = await addressPageHtml();
      expectIncludesAll(html, [
        'id="settings-host-subdomain"',
        "Host subdomain",
        "Check if the name is free",
      ]);
    });

    it("shows a registered subdomain on its secure host", async () => {
      enable();
      const cookie = await testCookie();
      const token = cookie.split("=").slice(1).join("=").split(";")[0];
      await settings.update.bunnySubdomain("mylisting.tickets.example.com");
      const response = await handleRequest(
        mockRequestWithHost(
          "/admin/settings/domains",
          "mylisting.tickets.example.com",
          {
            headers: { cookie: `__Host-session=${token}` },
          },
        ),
      );
      const html = await response.text();
      expect(response.status).toBe(200);
      expectIncludesAll(html, [
        "mylisting.tickets.example.com",
        "permanent and cannot be changed",
        "keeps working at the same time",
      ]);
    });

    it("rejects registration when DNS is not configured", async () => {
      const response = await postSubdomain("mylisting");
      await expectFormError(
        response,
        "Subdomain names are not turned on for this site. Ask your host to turn them on.",
        503,
      );
    });

    it("rejects a change after a subdomain is set", async () => {
      enable();
      const csrfToken = await testCsrfToken();
      const cookie = await testCookie();
      const token = cookie.split("=").slice(1).join("=");
      await settings.update.bunnySubdomain("existing.tickets.example.com");
      const response = await handleRequest(
        mockRequestWithHost(PATH, "existing.tickets.example.com", {
          body: `subdomain=mylisting&csrfToken=${encodeURIComponent(csrfToken)}`,
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            cookie: `__Host-session=${token}`,
          },
          method: "POST",
        }),
      );
      await expectFormError(
        response,
        "Your subdomain is already set. You cannot change it.",
        409,
      );
    });

    for (const subdomain of ["", "-invalid"]) {
      it(`rejects invalid subdomain ${JSON.stringify(subdomain)}`, async () => {
        enable();
        const response = await postSubdomain(subdomain);
        await expectFormError(
          response,
          "Use only lowercase letters, numbers, and hyphens. Start and end with a letter or a number.",
        );
      });
    }

    it("previews an available subdomain", async () => {
      enable();
      await withSubdomainCheck(subdomainCheck(true), async () => {
        const cookie = await testCookie();
        const response = await handleRequest(
          mockFormRequest(
            PATH,
            { csrfToken: await testCsrfToken(), subdomain: "mylisting" },
            cookie,
          ),
        );
        expectRedirectWithFlash(
          REDIRECT,
          "mylisting.tickets.example.com is free.",
        )(response);
        const html = await (
          await followRedirectWithFlash(response, handleRequest, cookie)
        ).text();
        assertStringIncludes(html, "mylisting.tickets.example.com");
      });
    });

    it("reports an availability-check error", async () => {
      enable();
      await withSubdomainCheck(
        { error: "DNS zone error", ok: false as const },
        async () => {
          await expectFormError(
            await postSubdomain("mylisting"),
            "DNS zone error",
            502,
          );
        },
      );
    });

    it("reports a subdomain that is already taken", async () => {
      enable();
      await withSubdomainCheck(subdomainCheck(false), async () => {
        await expectFormError(
          await postSubdomain("mylisting"),
          "mylisting is already taken. Try a different name.",
          409,
        );
      });
    });

    it("blocks registration until provider recovery is complete", async () => {
      enable();
      await requirePaymentProviderRecovery();
      const { response } = await adminFormPost(PATH, {
        save: "1",
        subdomain: "mylisting",
      });
      await expectFormError(
        response,
        "Choose the provider for existing payments before changing your domain.",
        409,
      );
      expect(settings.bunnySubdomain).toBe("");
    });

    it("registers and logs a subdomain while holding its task lock", async () => {
      enable();
      await withMockBunnyCdnApi(
        {
          registerBunnySubdomain: () => {
            expect(settings.currentTask).toBe("host-subdomain");
            return Promise.resolve({
              fullDomain: "mylisting.tickets.example.com",
              ok: true as const,
            });
          },
        },
        async () => {
          const { response } = await adminFormPost(PATH, {
            save: "1",
            subdomain: "mylisting",
          });
          expectRedirectWithFlash(
            REDIRECT,
            "Subdomain registered. Your site is now at mylisting.tickets.example.com.",
          )(response);
          expect(settings.bunnySubdomain).toBe("mylisting.tickets.example.com");
          await expectActivityLogged(
            "Host subdomain set to mylisting.tickets.example.com",
          );
        },
      );
    });

    it("reports a registration failure", async () => {
      enable();
      await withMockBunnyCdnApi(
        {
          registerBunnySubdomain: () =>
            Promise.resolve({ error: "DNS error", ok: false as const }),
        },
        async () => {
          const { response } = await adminFormPost(PATH, {
            save: "1",
            subdomain: "mylisting",
          });
          await expectFormError(response, "DNS error", 502);
        },
      );
    });

    it("rejects registration while another task is running", async () => {
      enable();
      await settings.update.currentTask("some-other-task");
      try {
        const { response } = await adminFormPost(PATH, {
          save: "1",
          subdomain: "mylisting",
        });
        await expectFormError(
          response,
          "Another task is already in progress",
          409,
        );
      } finally {
        await settings.update.currentTask("");
      }
    });
  },
);
