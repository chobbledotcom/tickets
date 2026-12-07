import { t } from "#i18n";
import { handleRequest } from "#routes";
import {
  checkSeedDraft,
  type SeedBlueprint,
  type SeedProblem,
} from "#shared/seeds/blueprint.ts";
import {
  type DraftCommand,
  type DraftKind,
  draftField,
  draftRevision,
  ROW_KEYS,
  rowMarkerField,
  type SeedDraft,
} from "#shared/seeds/draft.ts";
import { exampleSeedDraft } from "#shared/seeds/example.ts";
import { expectFlashRedirect } from "#test-utils/assertions.ts";
import type { TestFormValues } from "#test-utils/form-values.ts";
import { mockFormRequest } from "#test-utils/mocks.ts";
import { testCookie, testCsrfToken } from "#test-utils/session.ts";

/** The fields that the rows of one kind post: the hidden marker of each
 *  row, each text field, each ticked box, and each set of linked rows. A box
 *  that is not ticked posts nothing. */
/** A posted value: the text of a field, or each linked row of a list. */
const postedValue = (value: boolean | number[] | string): string | string[] =>
  Array.isArray(value) ? value.map(String) : String(value);

const rowFormFields = <
  Row extends Record<keyof Row, boolean | number[] | string>,
>(
  kind: DraftKind,
  rows: readonly Row[],
  keys: {
    flags: readonly (keyof Row & string)[];
    links: readonly (keyof Row & string)[];
    text: readonly (keyof Row & string)[];
  },
): [string, string | string[]][] =>
  rows.flatMap((row, index) => [
    [rowMarkerField(kind, index), "1"] satisfies [string, string],
    ...[...keys.text, ...keys.links].map((key): [string, string | string[]] => [
      draftField(kind, index, key),
      postedValue(row[key]),
    ]),
    ...keys.flags
      .filter((key) => row[key] === true)
      .map((key): [string, string] => [draftField(kind, index, key), "1"]),
  ]);

/** The names and values that the page posts for this draft. */
export const draftFormFields = (draft: SeedDraft): TestFormValues =>
  Object.fromEntries([
    ...rowFormFields("listings", draft.listings, ROW_KEYS.listings),
    ...rowFormFields("groups", draft.groups, ROW_KEYS.groups),
    ...rowFormFields("reviews", draft.reviews, ROW_KEYS.reviews),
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

/** The blueprint of a draft that must pass its check. */
export const blueprintOf = (draft: SeedDraft): SeedBlueprint => {
  const result = checkSeedDraft(draft);
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.blueprint;
};

/** The problems that the check finds in a draft. */
export const seedProblems = (draft: SeedDraft): SeedProblem[] => {
  const result = checkSeedDraft(draft);
  return result.ok ? [] : result.problems;
};

/** The draft with a change to its review at one index. */
export const reviewAt = (
  draft: SeedDraft,
  index: number,
  patch: Partial<SeedDraft["reviews"][number]>,
): SeedDraft => ({
  ...draft,
  reviews: draft.reviews.map((review, at) =>
    at === index ? { ...review, ...patch } : review,
  ),
});

/** Create the example draft through the page, and check the redirect that
 *  says what was made: one listing, one group, one review, five customers. */
export const createExampleData = async (today: string): Promise<void> => {
  const response = await postSeedDraft(exampleSeedDraft(today));
  await expectFlashRedirect(
    "/admin/seeds",
    t("admin.seeds.created", {
      attendees: 5,
      groups: 1,
      listings: 1,
      reviews: 1,
    }),
    true,
  )(response);
};
