import { handleRequest } from "#routes";
import {
  type DraftCommand,
  type DraftKind,
  draftField,
  draftRevision,
  GROUP_FLAG_KEYS,
  GROUP_TEXT_KEYS,
  LISTING_FLAG_KEYS,
  LISTING_TEXT_KEYS,
  rowMarkerField,
  type SeedDraft,
} from "#shared/seeds/draft.ts";
import type { TestFormValues } from "#test-utils/form-values.ts";
import { mockFormRequest } from "#test-utils/mocks.ts";
import { testCookie, testCsrfToken } from "#test-utils/session.ts";

/** The fields that one row posts: its hidden marker, each text field, and
 *  each ticked box. A box that is not ticked posts nothing. */
const rowFormFields = <Row extends object>(
  kind: DraftKind,
  rows: readonly Row[],
  textKeys: readonly (keyof Row & string)[],
  flagKeys: readonly (keyof Row & string)[],
): [string, unknown][] =>
  rows.flatMap((row, index) => [
    [rowMarkerField(kind, index), "1"],
    ...textKeys.map((key): [string, unknown] => [
      draftField(kind, index, key),
      row[key],
    ]),
    ...flagKeys
      .filter((key) => row[key] === true)
      .map((key): [string, unknown] => [draftField(kind, index, key), "1"]),
  ]);

/** The names and values that the page posts for this draft. */
export const draftFormFields = (draft: SeedDraft): TestFormValues =>
  Object.fromEntries([
    ...rowFormFields(
      "listings",
      draft.listings,
      LISTING_TEXT_KEYS,
      LISTING_FLAG_KEYS,
    ),
    ...rowFormFields("groups", draft.groups, GROUP_TEXT_KEYS, GROUP_FLAG_KEYS),
    ...draft.groups.map((group, index) => [
      draftField("groups", index, "members"),
      group.members.map(String),
    ]),
  ]);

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
