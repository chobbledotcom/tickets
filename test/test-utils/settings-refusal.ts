/** Check that an admin settings form refuses a value and stores nothing. */

import { expect } from "@std/expect";
import { expectFormError } from "#test-utils/assertions/redirect.ts";
import { adminFormPost } from "#test-utils/session.ts";

/** Post `fields` to `path`, then pin the error and the stored value,
 *  so a rejected save can never leave a partial write behind. */
export const expectFormValueRefused = async (
  {
    fields,
    message,
    path,
    stored,
  }: {
    fields: Record<string, string>;
    message: string;
    path: string;
    stored: () => unknown;
  },
  expected: unknown,
): Promise<void> => {
  const { response } = await adminFormPost(path, fields);
  await expectFormError(response, message);
  expect(stored()).toEqual(expected);
};
