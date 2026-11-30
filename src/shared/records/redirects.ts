/**
 * The redirect record: its table, its one write rule, and its admin surface.
 * An operator adds and deletes redirects. None is edited, so the record
 * declares no update.
 */

import {
  createRedirect,
  deleteRedirect,
  type Redirect,
  type RedirectConflict,
  type RedirectInput,
  redirects,
} from "#db/redirects.ts";
import { tables } from "#db/select/tables.ts";
import { t } from "#i18n";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import {
  checkRedirectFrom,
  checkRedirectTo,
  redirectKeyOfTarget,
} from "#shared/redirect-paths.ts";
import { defineRecord, type RecordShapeOf } from "#shared/rest/record.ts";
import { removeRow, resultWrites } from "#shared/rest/record-command.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";

/** The one redirect rule. It keeps the key of the missing page and the new
 *  address. It refuses an unsafe address and a redirect to its own page. Both
 *  doors answer the same refusal. The message of each refusal is the catalog
 *  key that ends with its code. */
export const redirectRule = (input: RedirectInput): Result<RedirectInput> => {
  if (
    input.fromPath.length > MAX_INPUT_LENGTH ||
    input.toUrl.length > MAX_INPUT_LENGTH
  ) {
    return errorResult(
      t("redirects.error.too_long", { max: MAX_INPUT_LENGTH }),
    );
  }
  const fromPath = checkRedirectFrom(input.fromPath);
  if (!fromPath.ok) {
    return errorResult(t(`redirects.error.from_${fromPath.error}`));
  }
  const toUrl = checkRedirectTo(input.toUrl);
  if (!toUrl.ok) return errorResult(t(`redirects.error.to_${toUrl.error}`));
  return redirectKeyOfTarget(toUrl.value) === fromPath.value
    ? errorResult(t("redirects.error.same_page"))
    : okResult({ fromPath: fromPath.value, toUrl: toUrl.value });
};

/** The name of a redirect is the page that it leaves. */
const fromPathOf = ({ fromPath }: { fromPath: string }): string => fromPath;

export const redirectRecord = defineRecord<
  RecordShapeOf<Redirect, RedirectInput>
>()({
  activityName: "Redirect",
  api: ADMIN_API_RESOURCES.redirects,
  getAll: redirects.getAll,
  logName: fromPathOf,
  nameField: "fromPath",
  nameLabel: "redirects.name_label",
  nameOf: fromPathOf,
  rule: redirectRule,
  surface: { deleteDestination: "redirectDelete", list: "redirects" },
  table: tables.redirects,
  write: resultWrites<Redirect, RedirectInput, RedirectConflict>({
    create: createRedirect,
    message: (conflict) => t(`redirects.error.${conflict}`),
    remove: removeRow((row) => deleteRedirect(row.id)),
    transaction: "own",
  }),
});
