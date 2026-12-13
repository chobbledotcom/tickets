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

const CREDENTIAL_HEADERS = ["Cookie", "Authorization", "Proxy-Authorization"];
const KEY_HEADERS = ["Accept-Language", ...CREDENTIAL_HEADERS];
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
      header("response", "X-Tickets-Origin-Cache", "*public*", true),
      header("response", "Set-Cookie", "*"),
    ],
  },
];

const cacheRules = (vary: string) => [
  ...guards.flatMap(
    ({ headerDescription, Description, OrderIndex, Triggers }) => [
      { ...privateResponse, Description, OrderIndex, Triggers },
      {
        ActionParameter1: "Cache-Control",
        ActionParameter2: PRIVATE,
        ActionType: 5,
        Description: headerDescription,
        Enabled: true,
        ExtraActions: [],
        OrderIndex: OrderIndex + 1,
        TriggerMatchingType: 0,
        Triggers,
      },
    ],
  ),
  {
    ActionParameter1: "Vary",
    ActionParameter2: vary,
    ActionType: 5,
    Description: "Tickets: preserve public page variants downstream",
    Enabled: true,
    ExtraActions: [],
    OrderIndex: -10,
    TriggerMatchingType: 0,
    Triggers: [header("response", "ETag", '*"p1.*')],
  },
];

const DOWNSTREAM_HEADERS = ["Accept-Encoding", ...KEY_HEADERS];

/** Header names are case-insensitive at both caches. */
const withHeaders = (first: string[], others: string[]): string[] => {
  const keys = new Set(first.map((name) => name.toLowerCase()));
  return [...first, ...others.filter((name) => !keys.has(name.toLowerCase()))];
};

export const siteCachePolicy = (headers: string[]) => ({
  rules: cacheRules(withHeaders(DOWNSTREAM_HEADERS, headers).join(", ")),
  settings: {
    ...ZONE_SETTINGS,
    CacheKeyHeaders: withHeaders(headers, KEY_HEADERS).join(","),
  },
});
