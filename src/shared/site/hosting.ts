/**
 * The hosting-provider layer everything that touches a built site's
 * infrastructure shares. It names which provider a site runs on, and whether
 * the host holds what it takes to reach a site on it.
 */

import type { HostingProvider } from "#features/built-sites/types.ts";
import { bunnyHostingProvider } from "#shared/bunny/cdn.ts";
import { denoHostingProvider } from "#shared/deno-deploy/api.ts";
import { getEnv } from "#shared/env.ts";
import { apiFaultText, paramFault } from "#shared/param-faults.ts";
import type { HostingProviderApi } from "#shared/provider-types.ts";
import { errorResult, type Failure } from "#shared/result.ts";

const HOSTING_PROVIDERS: Record<HostingProvider, HostingProviderApi> = {
  bunny: bunnyHostingProvider,
  deno: denoHostingProvider,
};

export const resolveHostingProvider = (
  provider: HostingProvider,
): HostingProviderApi => HOSTING_PROVIDERS[provider];

/** The words that refuse a site with no hosting id. */
export const noHostingId = (): Failure =>
  errorResult(apiFaultText(paramFault("hosting", "", "No hostingId")));

/**
 * A built site can only be reached on its hosting provider when it has a
 * hosting ID and the host holds the provider's API key. `blocked` finishes
 * the error message: "its secrets can't be read".
 */
export const siteHostingAccess = (
  site: { hostingId: string; hostingProvider: HostingProvider },
  blocked: string,
): { ok: true; hostingId: string } | Failure => {
  if (!site.hostingId) {
    return errorResult(
      apiFaultText(
        paramFault("hosting", "This site", `has no hosting ID, so ${blocked}.`),
      ),
    );
  }
  const { configEnvVar } = resolveHostingProvider(site.hostingProvider);
  if (!getEnv(configEnvVar)) {
    return errorResult(
      apiFaultText(
        paramFault(
          "config",
          configEnvVar,
          `is not configured on this host, so ${blocked}.`,
        ),
      ),
    );
  }
  return { hostingId: site.hostingId, ok: true };
};
