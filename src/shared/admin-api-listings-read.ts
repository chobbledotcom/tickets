// effects: pure
import * as v from "valibot";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";

const { admin_level, currency, features, listings } =
  ADMIN_API_RESOURCES.listings.listSchema.entries;

/** Older sites omit some metadata. Keep extra keys for CLI output. */
export const SiteListingsSchema = v.looseObject({
  admin_level: v.optional(admin_level),
  currency: v.optional(currency),
  features: v.optional(v.partial(v.looseObject(features.entries))),
  listings,
});
