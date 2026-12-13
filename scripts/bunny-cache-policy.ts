import { uniqueBy } from "#fp";
import {
  CREDENTIAL_HEADERS,
  ORIGIN_CACHE_HEADER,
  PRIVATE_IMMUTABLE,
  PUBLIC_PAGE_HEADERS,
} from "#shared/cache-headers.ts";

// Bunny's -1 selects the origin policy rather than a fixed lifetime.
const ZONE_SETTINGS = {
  AddHostHeader: true,
  CacheControlMaxAgeOverride: -1,
  CacheControlPublicMaxAgeOverride: -1,
  CacheErrorResponses: false,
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

const HEADER = { request: 1, response: 2 } as const;

const header = (
  side: keyof typeof HEADER,
  name: string,
  pattern: string,
  exclude = false,
) => ({
  Parameter1: name,
  PatternMatches: [pattern],
  PatternMatchingType: exclude ? 2 : 0,
  Type: HEADER[side],
});

const PRIVATE = "private, no-store";

const privateResponse = {
  ActionParameter1: "0",
  ActionType: 3, // Override cache time before the lookup, or reject storage after origin.
  Enabled: true,
  ExtraActions: [{ ActionParameter1: PRIVATE, ActionType: 25 }],
  TriggerMatchingType: 0, // Match any trigger.
};

const guards = [
  {
    Description: "Tickets: bypass private requests",
    headerDescription: "Tickets: mark private requests private downstream",
    OrderIndex: -30,
    Triggers: [
      ...CREDENTIAL_HEADERS.map((name) => header("request", name, "*")),
      { PatternMatches: ["GET"], PatternMatchingType: 2, Type: 9 },
    ],
  },
  {
    Description: "Tickets: store only explicit public responses",
    headerDescription: "Tickets: mark non-public responses private downstream",
    OrderIndex: -20,
    Triggers: [
      header("response", ORIGIN_CACHE_HEADER, "*public*", true),
      header("response", "Set-Cookie", "*"),
    ],
  },
];

const downstream = {
  ActionParameter1: "Cache-Control",
  ActionParameter2: PRIVATE,
  ActionType: 5,
  Enabled: true,
  ExtraActions: [],
  TriggerMatchingType: 0,
};

const cacheRules = (vary: string) => [
  ...guards.flatMap(
    ({ headerDescription, Description, OrderIndex, Triggers }) => [
      { ...privateResponse, Description, OrderIndex, Triggers },
      {
        ...downstream,
        Description: headerDescription,
        OrderIndex: OrderIndex + 1,
        Triggers,
      },
    ],
  ),
  {
    ...downstream,
    ActionParameter1: "Vary",
    ActionParameter2: vary,
    Description: "Tickets: preserve public page variants downstream",
    OrderIndex: -10,
    Triggers: [header("response", "ETag", '*"p1.*')],
  },
  {
    ...downstream,
    ActionParameter2: PRIVATE_IMMUTABLE,
    Description: "Tickets: keep immutable assets in the browser",
    OrderIndex: -9,
    Triggers: [header("response", ORIGIN_CACHE_HEADER, PRIVATE_IMMUTABLE)],
  },
];

const DOWNSTREAM_HEADERS = ["Accept-Encoding", ...PUBLIC_PAGE_HEADERS];

/** Header names are case-insensitive at both caches. */
const uniqueHeaders = uniqueBy((name: string) => name.toLowerCase());

export const siteCachePolicy = (headers: string[]) => ({
  rules: cacheRules(
    uniqueHeaders([...DOWNSTREAM_HEADERS, ...headers]).join(", "),
  ),
  settings: {
    ...ZONE_SETTINGS,
    CacheKeyHeaders: uniqueHeaders([...headers, ...PUBLIC_PAGE_HEADERS]).join(
      ",",
    ),
  },
});
