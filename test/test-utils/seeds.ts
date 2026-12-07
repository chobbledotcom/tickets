import { handleRequest } from "#routes";
import {
  type DraftCommand,
  draftField,
  draftRevision,
  LISTING_TEXT_KEYS,
  rowMarkerField,
  type SeedDraft,
} from "#shared/seeds/draft.ts";
import type { TestFormValues } from "#test-utils/form-values.ts";
import { mockFormRequest } from "#test-utils/mocks.ts";
import { testCookie, testCsrfToken } from "#test-utils/session.ts";

/** The names and values that the page posts for this draft: the hidden
 *  marker of each row, and each row field. */
export const draftFormFields = (draft: SeedDraft): TestFormValues =>
  Object.fromEntries(
    draft.listings.flatMap((row, index) => [
      [rowMarkerField("listings", index), "1"],
      ...LISTING_TEXT_KEYS.map((key) => [
        draftField("listings", index, key),
        row[key],
      ]),
      ...(row.customisableDays
        ? [[draftField("listings", index, "customisableDays"), "1"]]
        : []),
    ]),
  );

/** Send the example-data form as the seeded admin. The values are the same
 *  repeated row fields that the page posts. */
export const postSeedDraft = async (
  draft: SeedDraft,
  command: DraftCommand = "create",
  extra: TestFormValues = {},
): Promise<Response> =>
  handleRequest(
    mockFormRequest(
      "/admin/seeds",
      {
        command,
        csrfToken: await testCsrfToken(),
        previewed: command === "create" ? draftRevision(draft) : "",
        ...draftFormFields(draft),
        ...extra,
      },
      await testCookie(),
    ),
  );
