/**
 * The hosting-provider layer everything that touches a built site's
 * infrastructure shares. It names which provider a site runs on, and whether
 * the host holds what it takes to reach a site on it.
 */

import type { HostingProvider } from "#db/built-sites/types.ts";
import { bunnyHostingProvider } from "#shared/bunny-cdn.ts";
import { denoHostingProvider } from "#shared/deno-deploy-api.ts";
import { getEnv } from "#shared/env.ts";
import type { HostingProviderApi } from "#shared/provider-types.ts";
import type { Failure } from "#shared/result.ts";

/** A host rule can stop a write before the provider has a chance to fail. */
export type SiteFailure = Failure & { status?: 409 | 503 };

export const siteRefusal = (
  error: string,
  status: 409 | 503 = 409,
): SiteFailure => ({ error, ok: false, status });

const HOSTING_PROVIDERS: Record<HostingProvider, HostingProviderApi> = {
  bunny: bunnyHostingProvider,
  deno: denoHostingProvider,
};

export const resolveHostingProvider = (
  provider: HostingProvider,
): HostingProviderApi => HOSTING_PROVIDERS[provider];

/**
 * A built site can only be reached on its hosting provider when it has a
 * hosting ID and the host holds the provider's API key. `blocked` finishes
 * the error message: "its secrets can't be read".
 */
export const siteHostingAccess = (
  site: { hostingId: string; hostingProvider: HostingProvider },
  blocked: string,
): { ok: true; hostingId: string } | SiteFailure => {
  if (!site.hostingId) {
    return siteRefusal(`This site has no hosting ID, so ${blocked}.`);
  }
  const { configEnvVar } = resolveHostingProvider(site.hostingProvider);
  if (!getEnv(configEnvVar)) {
    return siteRefusal(
      `${configEnvVar} is not configured on this host, so ${blocked}.`,
      503,
    );
  }
  return { hostingId: site.hostingId, ok: true };
};
