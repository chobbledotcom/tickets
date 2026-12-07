import { handleRequest } from "#routes";
import {
  type DraftCommand,
  draftFormFields,
  draftRevision,
  type SeedDraft,
} from "#shared/seeds/draft.ts";
import type { TestFormValues } from "#test-utils/form-values.ts";
import { mockFormRequest } from "#test-utils/mocks.ts";
import { testCookie, testCsrfToken } from "#test-utils/session.ts";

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
