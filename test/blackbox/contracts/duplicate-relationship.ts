import { expect } from "@std/expect";
import { t } from "#i18n";
import type { Api } from "#test/blackbox/api.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { expectSeeOther } from "#test-utils/assertions.ts";

/** A child link can fail after the group copy commits. Show the result on the copy. */
export const expectGroupCopy = async (
  api: Api,
  response: Response,
  source: string,
  name: string,
  count: number,
  warnings: string[] = [],
): Promise<void> => {
  const location = expectSeeOther(response, /^\/admin\/groups\/\d+\?/);
  const { pathname } = new URL(location, "http://localhost");
  expect(await api.get(`/api${pathname}`)).toMatchObject({
    body: { group: { name } },
    status: 200,
  });
  const success = `Duplicated '${source}' to '${name}' (x${count} listings)`;
  const message = warnings.length
    ? t("listings_table.group_duplicate_children_dropped", {
        reason: warnings.join("; "),
        success,
      })
    : success;
  await expectFlashRedirect(pathname, message, warnings.length === 0)(response);
};
