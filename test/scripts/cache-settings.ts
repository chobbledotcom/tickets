import { siteCachePolicy } from "#scripts/bunny-cache-policy.ts";

/* jscpd:ignore-start -- static data, not code */
export const expectedZoneSettings = {
  AddHostHeader: true,
  CacheControlMaxAgeOverride: -1,
  CacheControlPublicMaxAgeOverride: -1,
  CacheErrorResponses: false,
  CacheKeyHeaders: "Accept-Language,Cookie,Authorization,Proxy-Authorization",
  DisableCookies: false,
  EdgeScriptExecutionPhase: 0,
  EnableCacheSlice: false,
  EnableHostnameVary: true,
  EnableQueryStringOrdering: false,
  EnableRequestCoalescing: false,
  EnableSmartCache: false,
  IgnoreQueryStrings: false,
  QueryStringVaryParameters: [],
  UseBackgroundUpdate: false,
  UseStaleWhileOffline: false,
  UseStaleWhileUpdating: false,
};
/* jscpd:ignore-end */

export const installedZone = {
  ...expectedZoneSettings,
  EdgeRules: siteCachePolicy([]).rules.map((rule, index) => ({
    ...rule,
    Guid: `rule-${index}`,
    ReadOnly: false,
  })),
};
