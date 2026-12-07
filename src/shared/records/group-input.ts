// effects: pure
/** The complete group write input, with the stored defaults filled. */

import type { GroupInput } from "#shared/records/group-fields.ts";

/** Fill every group field that the caller leaves out, so a create, an import,
 *  and the example-data seeder build the same complete input. */
export const completeGroupInput = (
  input: Pick<GroupInput, "name" | "slug" | "slugIndex"> & Partial<GroupInput>,
): GroupInput => ({
  description: "",
  hidden: false,
  hidePackageListings: false,
  isPackage: false,
  maxAttendees: 0,
  scanChecksInAllListings: false,
  showHiddenListings: true,
  termsAndConditions: "",
  ...input,
});
