import {
  builtSites,
  findBuiltSiteById,
  updateBuiltSiteRenewalState,
} from "#features/built-sites/db.ts";
import type {
  BuiltSite,
  BuiltSiteFormInput,
} from "#features/built-sites/types.ts";
import { withEnv } from "#test-utils/env.ts";
import {
  checkboxFlags,
  createRecordFormActions,
  doAuthenticatedFormRequest,
  lastRecordOf,
} from "./request.ts";

/** The built-sites admin routes 404 unless CAN_BUILD_SITES is on (the feature
 * is hidden otherwise), so a helper that drives those routes to make test data
 * enables the flag for the duration of its own request — mirroring the real
 * precondition — then restores it. */
const withBuilderEnabled = async <T>(run: () => Promise<T>): Promise<T> => {
  using _env = withEnv({ CAN_BUILD_SITES: "true" });
  return await run();
};

/**
 * Provision a test built site for renewals: writes a fresh token + HMAC index
 * directly via updateBuiltSiteRenewalState. Skips the admin route intentionally
 * — admin-route coverage lives in test/admin-built-sites-actions.test.ts.
 */
export const provisionTestBuiltSite = async (
  siteId: number,
  opts: { readOnlyFrom?: string } = {},
): Promise<{ token: string; tokenIndex: string }> => {
  const { generateRenewalToken } = await import("#shared/renewal-token.ts");
  const { index, token } = await generateRenewalToken();
  const readOnlyFrom = opts.readOnlyFrom ?? "2099-01-01T00:00:00.000Z";
  await updateBuiltSiteRenewalState(siteId, {
    readOnlyFrom,
    renewalToken: token,
    renewalTokenIndex: index,
  });
  return { token, tokenIndex: index };
};

export const createTestBuiltSite = (
  overrides: Partial<BuiltSiteFormInput> = {},
): Promise<BuiltSite> => {
  const dbProvider = overrides.dbProvider ?? "bunny";
  const hostingProvider = overrides.hostingProvider ?? "bunny";
  const input: BuiltSiteFormInput = {
    assignable: overrides.assignable ?? false,
    dbProvider,
    dbToken: overrides.dbToken ?? "",
    dbUrl: overrides.dbUrl ?? "",
    hostingId: overrides.hostingId ?? "",
    hostingProvider,
    name: overrides.name ?? "Test Site",
    siteUrl: overrides.siteUrl ?? "https://test.b-cdn.net",
    ...(overrides.updates ? { updates: overrides.updates } : {}),
  };

  return withBuilderEnabled(() =>
    doAuthenticatedFormRequest(
      "/admin/built-sites",
      {
        dbProvider: dbProvider,
        dbToken: input.dbToken,
        dbUrl: input.dbUrl,
        hostingId: input.hostingId,
        hostingProvider: hostingProvider,
        name: input.name,
        siteUrl: input.siteUrl,
        ...checkboxFlags({ assignable: input.assignable }),
        ...(input.updates ? { updates: input.updates } : {}),
      },
      lastRecordOf(() => builtSites.getAll()),
      "create built site",
    ),
  );
};

export const { remove: deleteTestBuiltSite, update: updateTestBuiltSite } =
  createRecordFormActions<BuiltSite, Partial<BuiltSiteFormInput>>({
    basePath: "/admin/built-sites",
    flags: ["assignable"],
    label: "built site",
    load: findBuiltSiteById,
    text: ["dbToken", "dbUrl", "hostingId", "name", "siteUrl", "updates"],
    wrap: withBuilderEnabled,
  });
