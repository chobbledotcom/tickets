// effects: pure
import * as v from "valibot";
import { guardFor } from "#shared/validation/guard.ts";

/** Release channels ordered from most to least eager. */
/* jscpd:ignore-start -- standard valibot picklist and type guard */
export const UPDATE_TIERS = ["alpha", "beta", "release"] as const;
export const UpdateTierSchema = v.picklist(UPDATE_TIERS);
export type UpdateTier = v.InferOutput<typeof UpdateTierSchema>;
export const DEFAULT_UPDATE_TIER: UpdateTier = "release";
export const isUpdateTier = guardFor(UpdateTierSchema);
/* jscpd:ignore-end */

export const siteAcceptsDeployTier = (
  siteTier: UpdateTier,
  deployTier: UpdateTier,
): boolean =>
  UPDATE_TIERS.indexOf(siteTier) <= UPDATE_TIERS.indexOf(deployTier);

export type HostingProvider = "bunny" | "deno";
export type DbProvider = "bunny" | "turso";

export const providerOrBunny = <
  TProvider extends Exclude<HostingProvider | DbProvider, "bunny">,
>(
  value: string | null | undefined,
  provider: TProvider,
): "bunny" | TProvider => (value === provider ? provider : "bunny");

export interface BuiltSite {
  assignable: boolean;
  assignedAttendeeId: number | null;
  /** @unread-fields dynamic-read: Built-site column definitions read this field by key. */
  assignedListingId: number | null;
  created: string;
  /** Epoch milliseconds for a waiting rotation. Negative means a provider
   * operation owns the claim. Zero is idle. */
  databaseKeyRotationStarted: number;
  dbProvider: DbProvider;
  dbToken: string;
  dbUrl: string;
  hostingId: string;
  hostingProvider: HostingProvider;
  id: number;
  name: string;
  readOnlyFrom: string;
  renewalToken: string | null;
  renewalTokenIndex: string | null;
  scheduledTaskKey: string | null;
  siteDataRevision: number;
  siteUrl: string;
  updates: UpdateTier;
}

export type BuiltSiteFormInput = Pick<
  BuiltSite,
  "name" | "siteUrl" | "dbUrl" | "dbToken" | "hostingId" | "assignable"
> &
  Partial<Pick<BuiltSite, "updates" | "hostingProvider" | "dbProvider">>;

export type BuiltSitePlainFields = Pick<
  BuiltSite,
  | "assignable"
  | "assignedAttendeeId"
  | "assignedListingId"
  | "databaseKeyRotationStarted"
  | "readOnlyFrom"
  | "renewalTokenIndex"
  | "siteDataRevision"
  | "updates"
>;

export type BuiltSiteBlobFields = Pick<
  BuiltSite,
  | "hostingId"
  | "siteUrl"
  | "dbToken"
  | "dbUrl"
  | "name"
  | "renewalToken"
  | "hostingProvider"
  | "dbProvider"
  | "scheduledTaskKey"
>;

export type BuiltSiteBlobInput = Omit<BuiltSiteBlobFields, "renewalToken"> &
  Partial<Pick<BuiltSiteBlobFields, "renewalToken">>;

export type BuiltSiteUpdate = Partial<BuiltSitePlainFields> &
  Partial<BuiltSiteBlobInput>;
