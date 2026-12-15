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

const privateRequestTriggers = [
  {
    Parameter1: "Cookie",
    PatternMatches: ["*"],
    PatternMatchingType: 0,
    Type: 1,
  },
  {
    Parameter1: "Authorization",
    PatternMatches: ["*"],
    PatternMatchingType: 0,
    Type: 1,
  },
  {
    Parameter1: "Proxy-Authorization",
    PatternMatches: ["*"],
    PatternMatchingType: 0,
    Type: 1,
  },
  { PatternMatches: ["GET"], PatternMatchingType: 2, Type: 9 },
];

const privateResponseTriggers = [
  {
    Parameter1: "X-Tickets-Origin-Cache",
    PatternMatches: ["*public*"],
    PatternMatchingType: 2,
    Type: 2,
  },
  {
    Parameter1: "Set-Cookie",
    PatternMatches: ["*"],
    PatternMatchingType: 0,
    Type: 2,
  },
];

export const expectedEdgeRules = (
  vary = "Accept-Encoding, Accept-Language, Cookie, Authorization, Proxy-Authorization",
) => [
  {
    ActionParameter1: "0",
    ActionType: 3,
    Description: "Tickets: bypass private requests",
    Enabled: true,
    ExtraActions: [{ ActionParameter1: "private, no-store", ActionType: 25 }],
    OrderIndex: -30,
    TriggerMatchingType: 0,
    Triggers: privateRequestTriggers,
  },
  {
    ActionParameter1: "Cache-Control",
    ActionParameter2: "private, no-store",
    ActionType: 5,
    Description: "Tickets: mark private requests private downstream",
    Enabled: true,
    ExtraActions: [],
    OrderIndex: -29,
    TriggerMatchingType: 0,
    Triggers: privateRequestTriggers,
  },
  {
    ActionParameter1: "0",
    ActionType: 3,
    Description: "Tickets: store only explicit public responses",
    Enabled: true,
    ExtraActions: [{ ActionParameter1: "private, no-store", ActionType: 25 }],
    OrderIndex: -20,
    TriggerMatchingType: 0,
    Triggers: privateResponseTriggers,
  },
  {
    ActionParameter1: "Cache-Control",
    ActionParameter2: "private, no-store",
    ActionType: 5,
    Description: "Tickets: mark non-public responses private downstream",
    Enabled: true,
    ExtraActions: [],
    OrderIndex: -19,
    TriggerMatchingType: 0,
    Triggers: privateResponseTriggers,
  },
  {
    ActionParameter1: "Vary",
    ActionParameter2: vary,
    ActionType: 5,
    Description: "Tickets: preserve public page variants downstream",
    Enabled: true,
    ExtraActions: [],
    OrderIndex: -10,
    TriggerMatchingType: 0,
    Triggers: [
      {
        Parameter1: "ETag",
        PatternMatches: ['*"p1.*'],
        PatternMatchingType: 0,
        Type: 2,
      },
    ],
  },
  {
    ActionParameter1: "Cache-Control",
    ActionParameter2: "private, max-age=31536000, immutable",
    ActionType: 5,
    Description: "Tickets: keep immutable assets in the browser",
    Enabled: true,
    ExtraActions: [],
    OrderIndex: -9,
    TriggerMatchingType: 0,
    Triggers: [
      {
        Parameter1: "X-Tickets-Origin-Cache",
        PatternMatches: ["private, max-age=31536000, immutable"],
        PatternMatchingType: 0,
        Type: 2,
      },
    ],
  },
];
/* jscpd:ignore-end */

export const installedZone = {
  ...expectedZoneSettings,
  EdgeRules: expectedEdgeRules().map((rule, index) => ({
    ...rule,
    Guid: `rule-${index}`,
    ReadOnly: false,
  })),
};
