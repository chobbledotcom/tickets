import { records } from "#db/record-table.ts";
import { parseSiteDataBlob } from "#features/built-sites/blob.ts";
import { createBuiltSite } from "#features/built-sites/db.ts";
import type { BuiltSiteFormInput } from "#features/built-sites/types.ts";
import { requireValue } from "#shared/required-value.ts";

export const builtSiteFormInput = (
  overrides: Partial<BuiltSiteFormInput> = {},
): BuiltSiteFormInput => ({
  assignable: false,
  dbToken: "",
  dbUrl: "",
  hostingId: "",
  name: "Original",
  siteUrl: "original.bunny.run",
  ...overrides,
});

/** Store a new site from `input`, and give back the stored row with its blob
 *  opened. */
export const storedSiteRow = async (
  input: Parameters<typeof createBuiltSite>[0],
) => {
  const { id } = await createBuiltSite(input);
  const row = requireValue(
    await records.built_sites.find(id),
    `Built site ${id} was not stored`,
  );
  return { ...row, blob: parseSiteDataBlob(row.siteData) };
};
