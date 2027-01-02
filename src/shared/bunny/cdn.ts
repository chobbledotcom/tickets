/** Bunny CDN hosting provider. This module assembles the resource clients
 *  (pull zone, DNS, edge script) behind the stubbable `bunnyCdnApi` seam that
 *  tests stub. It also exposes the hosting provider and entry points. */

import { delay } from "#shared/now.ts";
import { apiFaultText, paramFault } from "#shared/param-faults.ts";
import type { HostingProviderApi } from "#shared/provider-types.ts";
import {
  eachResult,
  errorResult,
  okResult,
  type Result,
} from "#shared/result.ts";
import { type BunnyApiResult, bunnyVoidResult } from "./api.ts";
import {
  checkSubdomainAvailableImpl,
  type DomainResult,
  deleteDnsRecordImpl,
  getDnsZoneImpl,
  registerBunnySubdomainImpl,
  type SubdomainAvailability,
} from "./dns.ts";
import {
  createEdgeScriptImpl,
  listEdgeScriptSecretsImpl,
  publishEdgeScriptImpl,
  setEdgeScriptSecretImpl,
} from "./edge-script.ts";
import {
  configurePullZoneCacheImpl,
  type EdgeScriptLookup,
  findPullZoneIdImpl,
  getCdnHostnameImpl,
  getEdgeScriptImpl,
  validateCustomDomainImpl,
} from "./pull-zone.ts";

/** The edge-script read the derived pull-zone lookups go through: a replaced
 *  bunnyCdnApi.getEdgeScript is the one they use. The return type is concrete
 *  because the body references this module's API object. */
const edgeScriptLookup = (): EdgeScriptLookup => ({
  getEdgeScript: () => bunnyCdnApi.getEdgeScript(),
});

/** Stubbable API for testing. Every cross-client route in the impls below goes
 *  back through this object, so a stub on one method reroutes that step. The
 *  three composed entries carry return types because they reference this very
 *  object in their wiring. */
export const bunnyCdnApi = {
  checkSubdomainAvailable: (
    subdomain: string,
  ): Promise<SubdomainAvailability> =>
    checkSubdomainAvailableImpl({
      getDnsZone: () => bunnyCdnApi.getDnsZone(),
    })(subdomain),
  configurePullZoneCache: configurePullZoneCacheImpl,
  createEdgeScript: createEdgeScriptImpl,
  delay,
  deleteDnsRecord: deleteDnsRecordImpl,
  findPullZoneId: findPullZoneIdImpl(edgeScriptLookup()),
  getCdnHostname: getCdnHostnameImpl(edgeScriptLookup()),
  getDnsZone: getDnsZoneImpl,
  getEdgeScript: getEdgeScriptImpl,
  listEdgeScriptSecrets: listEdgeScriptSecretsImpl,
  publishEdgeScript: publishEdgeScriptImpl,
  registerBunnySubdomain: (subdomain: string): Promise<DomainResult> =>
    registerBunnySubdomainImpl({
      checkSubdomainAvailable: (checked) =>
        bunnyCdnApi.checkSubdomainAvailable(checked),
      delay: (ms) => bunnyCdnApi.delay(ms),
      deleteDnsRecord: (zoneId, recordId) =>
        bunnyCdnApi.deleteDnsRecord(zoneId, recordId),
      getCdnHostname: () => bunnyCdnApi.getCdnHostname(),
      validateCustomDomain: (hostname) =>
        bunnyCdnApi.validateCustomDomain(hostname),
    })(subdomain),
  setEdgeScriptSecret: setEdgeScriptSecretImpl,
  validateCustomDomain: (hostname: string): Promise<BunnyApiResult> =>
    validateCustomDomainImpl({
      findPullZoneId: () => bunnyCdnApi.findPullZoneId(),
    })(hostname),
};

const setScriptSecrets = (
  scriptId: number,
  secrets: readonly [string, string][],
): Promise<Result<void>> =>
  eachResult(secrets, ([name, value]) =>
    bunnyCdnApi.setEdgeScriptSecret(scriptId, name, value),
  );

export const bunnyHostingProvider: HostingProviderApi = {
  configEnvVar: "BUNNY_API_KEY",
  async getSecretNames(hostingId) {
    const result = await bunnyCdnApi.listEdgeScriptSecrets(Number(hostingId));
    return result.ok ? okResult(result.secrets.map((s) => s.Name)) : result;
  },
  async prepareSite(name, code, secrets) {
    const createResult = await bunnyCdnApi.createEdgeScript(name, code);
    if (!createResult.ok) return createResult;
    const { scriptId, pullZoneId, defaultHostname } = createResult;
    const pzResult = await bunnyCdnApi.configurePullZoneCache(pullZoneId);
    if (!pzResult.ok) return pzResult;
    const secretResult = await setScriptSecrets(scriptId, [
      ...secrets,
      ["BUNNY_SCRIPT_ID", String(scriptId)],
    ]);
    if (!secretResult.ok) {
      return errorResult(
        apiFaultText(
          paramFault(
            "secrets",
            "",
            `Failed to set secrets: ${secretResult.error}`,
          ),
        ),
      );
    }
    return okResult({ defaultHostname, hostingId: String(scriptId) });
  },
  async publishSite(hostingId) {
    return bunnyVoidResult(
      await bunnyCdnApi.publishEdgeScript(Number(hostingId)),
    );
  },
  async setSecrets(hostingId, secrets) {
    const scriptId = Number(hostingId);
    if (Number.isNaN(scriptId)) {
      return errorResult(
        apiFaultText(paramFault("hosting", "", "No hostingId")),
      );
    }
    return setScriptSecrets(scriptId, secrets);
  },
};

/** Validate a custom domain (delegates to bunnyCdnApi for testability). */
export const validateCustomDomain = (
  hostname: string,
): Promise<BunnyApiResult> => bunnyCdnApi.validateCustomDomain(hostname);

/** Check whether a bunny subdomain is available. */
export const checkSubdomainAvailable = (subdomain: string) =>
  bunnyCdnApi.checkSubdomainAvailable(subdomain);

/** Register a bunny subdomain (DNS + CDN). */
export const registerBunnySubdomain = (subdomain: string) =>
  bunnyCdnApi.registerBunnySubdomain(subdomain);

/** Get CDN hostname (delegates to bunnyCdnApi for testability). */
export const getCdnHostname = (): ReturnType<
  typeof bunnyCdnApi.getCdnHostname
> => bunnyCdnApi.getCdnHostname();

export type { DomainResult };
