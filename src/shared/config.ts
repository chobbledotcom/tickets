// effects: pure
/**
 * Configuration module for the ticket reservation system.
 * Reads configuration from the database. Values are set during the setup
 * phase. Payment providers and keys are configured via admin settings, and
 * the sensitive ones are stored encrypted in the database.
 */

import { settingsRead } from "#db/settings/read.ts";
import { envFlag, getEnv, requireEnv } from "#shared/env.ts";
import { stateCell } from "#shared/fp-cells.ts";
import { paymentProviderHasCredentials } from "#shared/payment-provider-status.ts";
import {
  currentRequestStore,
  getRequestEffectiveDomain,
  setRequestEffectiveDomain,
} from "#shared/request-context.ts";
import { slugify } from "#shared/slug.ts";
import type { PaymentProviderType } from "#types";

/** One getter for an env var: required, or empty when it is not set. */
const envGetter = (name: string, required: boolean) => (): string =>
  required ? requireEnv(name) : (getEnv(name) ?? "");

/**
 * Pick the value for the active payment provider from a per-provider set, or
 * `null` when no provider is active. The set is keyed by the provider union,
 * so a caller cannot forget a provider. Leaving one out is a compile error at
 * the call site instead of a silent `null` on a live site.
 */
export const providerValue = <T>(
  provider: PaymentProviderType | null,
  values: Readonly<Record<PaymentProviderType, T>>,
): T | null => (provider === null ? null : values[provider]);

/** Whether an active provider has the credentials a sale needs. */
export const isPaymentsEnabled = (): boolean => {
  const provider = settingsRead.paymentProvider;
  return provider !== null && paymentProviderHasCredentials(provider);
};

/** The provider that takes payment for a sale, or null when the site takes no
 * payment. Null is the documented answer for a provider-less site. */
export const saleProviderOrNull = (): PaymentProviderType | null =>
  isPaymentsEnabled() ? settingsRead.paymentProvider : null;

/**
 * Get booking fee percentage from database.
 * Returns 0 if not set.
 */
export const getBookingFee = (): number =>
  Number.parseFloat(settingsRead.bookingFee) || 0;

/**
 * The domain used before any request resolves a real one — and the single
 * place the "localhost" fallback lives. The effective domain is seeded to this
 * at module load and reset to it between tests, so it is always a real string.
 */
const DEFAULT_DOMAIN = "localhost";

/**
 * The domain work outside a request reads: an error report sent from a failed
 * migration or a background job must still name the site. Requests never read
 * this. Each request carries its own domain on the request store. Two
 * concurrent requests with different hostnames therefore cannot seed each
 * other's domain into rendered links, QR codes, or cookies.
 */
const fallbackDomain = stateCell(DEFAULT_DOMAIN);

const isIpv4Loopback = (domain: string): boolean => {
  const parts = domain.split(".");
  return (
    parts.length === 4 &&
    parts[0] === "127" &&
    parts.every((part) => {
      const value = Number(part);
      return /^\d+$/.test(part) && value >= 0 && value <= 255;
    })
  );
};

const isLocalDevelopmentHost = (domain: string): boolean =>
  domain === DEFAULT_DOMAIN ||
  domain.endsWith(".localhost") ||
  domain === "[::1]" ||
  domain === "::1" ||
  isIpv4Loopback(domain);

/** Load the effective domain from DB, falling back to the request URL hostname. */
export const loadEffectiveDomain = (requestUrl: URL): string => {
  const domain = effectiveDomainFromSettings(
    settingsRead.customDomain,
    settingsRead.bunnySubdomain,
    settingsRead.customDomainLastValidated,
    requestUrl.hostname,
  );
  setRequestEffectiveDomain(domain);
  fallbackDomain.write(domain);
  return domain;
};

/** The site's own domain from its settings, falling back to the host the
 * request named: a validated custom domain wins, then the Bunny subdomain.
 * Every absolute-URL reader shares it, so the readers cannot disagree. */
export const effectiveDomainFromSettings = (
  customDomain: string,
  bunnySubdomain: string,
  customDomainLastValidated: string,
  requestHost: string,
): string =>
  customDomain && customDomainLastValidated
    ? customDomain
    : bunnySubdomain || requestHost;

/**
 * Seed the effective domain from the request's own hostname.
 *
 * loadEffectiveDomain() runs late in the request (after settings are loaded).
 * Without early seeding, earlier failures — such as cold-boot database
 * migrations — will read the bare "localhost" fallback in error notifications.
 * Seeding the request host early makes those notifications (for example ntfy
 * titles) identify the real site. The value is refined later by
 * loadEffectiveDomain() once the custom domain is known.
 */
export const seedEffectiveDomainHost = (requestUrl: URL): void => {
  setRequestEffectiveDomain(requestUrl.hostname);
  fallbackDomain.write(requestUrl.hostname);
};

/** Get the effective domain synchronously: the live request's own domain, or
 * DEFAULT_DOMAIN otherwise. A live request without a seeded domain reads
 * DEFAULT_DOMAIN, never the fallback. The fallback names the site for
 * out-of-request reporting, and one request's host must not answer another's
 * security-header decision. */
export const getEffectiveDomain = (): string =>
  getRequestEffectiveDomain() ??
  (currentRequestStore() ? DEFAULT_DOMAIN : fallbackDomain.get());

/**
 * Whether we are serving a real, resolved host rather than the default. Gates
 * HTTPS-only behaviour — Secure/`__Host-` cookies and the HSTS header — which
 * must stay off for local development on DEFAULT_DOMAIN.
 */
export const isSecureMode = (): boolean =>
  !isLocalDevelopmentHost(getEffectiveDomain());

/** Reset effective domain cache back to the default (for testing). */
export const resetEffectiveDomain = (): void => {
  setRequestEffectiveDomain(DEFAULT_DOMAIN);
  fallbackDomain.write(DEFAULT_DOMAIN);
};

/** Set effective domain directly (for testing): the live request's store when
 * one is being served, the out-of-request fallback otherwise. */
export const setEffectiveDomainForTest = (domain: string): void => {
  setRequestEffectiveDomain(domain);
  fallbackDomain.write(domain);
};

/**
 * Get allowed embed hosts from database (encrypted, parsed to array)
 * Returns empty array if not configured (embedding allowed from anywhere)
 */
export const getEmbedHosts = async (): Promise<string[]> => {
  const raw = settingsRead.embedHosts;
  if (!raw) return [];
  const { parseEmbedHosts } = await import("#shared/embed-hosts.ts");
  return parseEmbedHosts(raw);
};

/** True only when every named environment variable carries a value. Each
 * "is this integration set up" answer below is one of these, so a new one
 * names its variables rather than writing the check again. */
const allEnvSet =
  (...names: string[]): (() => boolean) =>
  (): boolean =>
    names.every((name) => !!getEnv(name));

/**
 * Check if Bunny CDN pull zone management is enabled
 * Requires both BUNNY_API_KEY and BUNNY_SCRIPT_ID to be set
 */
export const isBunnyCdnEnabled = allEnvSet("BUNNY_API_KEY", "BUNNY_SCRIPT_ID");

/**
 * Get the Bunny CDN API key from environment
 */
export const getBunnyApiKey = envGetter("BUNNY_API_KEY", true);

/**
 * Check if Bunny DNS subdomain feature is enabled.
 * Requires BUNNY_API_KEY and BUNNY_DNS_ZONE_ID to be set.
 */
export const isBunnyDnsEnabled = allEnvSet(
  "BUNNY_API_KEY",
  "BUNNY_DNS_ZONE_ID",
);

/** Check if either custom domains or host subdomains are enabled. */
export const isDomainsEnabled = (): boolean =>
  isBunnyCdnEnabled() || isBunnyDnsEnabled();

/** Check if the Bunny hosted database provider is enabled (requires BUNNY_API_KEY). */
export const isBunnyDbEnabled = allEnvSet("BUNNY_API_KEY");

/** Check if this instance can build other sites. */
export const isBuilderEnabled = envFlag("CAN_BUILD_SITES");

/** Get the Bunny DNS zone ID from environment */
export const getBunnyDnsZoneId = envGetter("BUNNY_DNS_ZONE_ID", true);

/** Get the Bunny DNS subdomain suffix (for example ".tickets") from environment */
export const getBunnyDnsSubdomainSuffix = envGetter(
  "BUNNY_DNS_SUBDOMAIN_SUFFIX",
  false,
);

/**
 * Get the Bunny Edge Script ID from environment
 */
export const getBunnyScriptId = envGetter("BUNNY_SCRIPT_ID", true);

/**
 * Diagnostic key gating the verbose `/health` response. Empty when unset, in
 * which case `/health` only ever returns the plain liveness reply. Holding the
 * key reveals non-private build/runtime diagnostics (commit, build time) that
 * are useful for operators but needlessly helpful to an attacker.
 */
export const getDebugKey = envGetter("DEBUG_KEY", false);

/**
 * Get the Botpoison public key from environment (safe to expose to browsers).
 * Returns empty string when unset.
 */
export const getBotpoisonPublicKey = envGetter("BOTPOISON_PUBLIC_KEY", false);

/**
 * Get the Botpoison secret key from environment (server-side verification only).
 * Returns empty string when unset.
 */
export const getBotpoisonSecretKey = envGetter("BOTPOISON_SECRET_KEY", false);

/**
 * Check if Botpoison spam protection is configured.
 * Requires both BOTPOISON_PUBLIC_KEY and BOTPOISON_SECRET_KEY to be set.
 * This gates the public contact form feature.
 */
export const isBotpoisonEnabled = allEnvSet(
  "BOTPOISON_PUBLIC_KEY",
  "BOTPOISON_SECRET_KEY",
);

/**
 * Whether the inter-instance site-credentials endpoint is enabled. Off unless
 * MAIN_INSTANCE_KEY is set, so a non-builder instance never exposes it. The
 * upgrade workflows read the same value from a GitHub secret.
 */
export const isInstanceApiEnabled = allEnvSet("MAIN_INSTANCE_KEY");

/** The shared secret authorizing the inter-instance site-credentials endpoint. */
export const getMainInstanceKey = envGetter("MAIN_INSTANCE_KEY", true);

/* jscpd:ignore-start -- declarative provider env getter exports */
/** Check if Deno Deploy hosting has its token, organization ID, and domain slug. */
export const isDenoDeployEnabled = allEnvSet(
  "DENO_DEPLOY_TOKEN",
  "DENO_DEPLOY_ORG_ID",
  "DENO_DEPLOY_ORG_SLUG",
);

/** Get the Deno Deploy API token from environment. */
export const getDenoDeployToken = envGetter("DENO_DEPLOY_TOKEN", true);

/** Get the Deno Deploy organization ID from environment. */
export const getDenoDeployOrgId = envGetter("DENO_DEPLOY_ORG_ID", true);

/** Get the Deno Deploy organization slug used in managed production domains. */
export const getDenoDeployOrgSlug = envGetter("DENO_DEPLOY_ORG_SLUG", true);
/* jscpd:ignore-end */

/** DEFAULT_DB_HOST's provider: "turso" when set to it, "bunny" otherwise. */
export const getDefaultDbProvider = (): "bunny" | "turso" =>
  getEnv("DEFAULT_DB_HOST") === "turso" ? "turso" : "bunny";

/** Whether Turso hosting has its API token, organization, and group set. */
export const isTursoEnabled = allEnvSet(
  "TURSO_API_TOKEN",
  "TURSO_ORGANIZATION",
  "TURSO_GROUP",
);

/** Get the Turso API token from environment. */
export const getTursoApiToken = envGetter("TURSO_API_TOKEN", true);

/** Get the Turso organization name from environment. */
export const getTursoOrganization = envGetter("TURSO_ORGANIZATION", true);

/** Get the Turso database group from environment. */
export const getTursoGroup = envGetter("TURSO_GROUP", true);

/**
 * Sanitize a site name into a valid provider resource slug: the shared
 * {@link slugify}, capped at `maxLength` with any hyphen the cut left trimmed.
 */
const slugifyForProvider = (name: string, maxLength: number): string =>
  slugify(name).slice(0, maxLength).replace(/-+$/, "");

/** Turns a site name into a provider-safe slug. */
type SlugRule = (name: string) => string;

/** A provider's resource-name rule: the provider slug capped at `maxLength`
 * and padded with `pad` when under `minLength`. A provider needing only a
 * non-empty name sets `minLength` to 1 and uses `pad` as the empty fallback. */
const providerSlugRule =
  ({
    maxLength,
    minLength,
    pad,
  }: {
    maxLength: number;
    minLength: number;
    pad: string;
  }): SlugRule =>
  (name) => {
    const slug = slugifyForProvider(name, maxLength);
    return slug.length >= minLength
      ? slug
      : `${slug}${pad}`.slice(0, maxLength);
  };

/** Deno Deploy app names: 3–32 chars, lowercase letters, numbers, hyphens. */
export const denoDeployAppSlug: SlugRule = providerSlugRule({
  maxLength: 32,
  minLength: 3,
  pad: "app",
});

/** Turso database names: non-empty, at most 63 chars. */
export const tursoDatabaseSlug: SlugRule = providerSlugRule({
  maxLength: 63,
  minLength: 1,
  pad: "db",
});
