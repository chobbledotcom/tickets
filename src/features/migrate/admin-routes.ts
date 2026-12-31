/** One-off migration pages: repairs for records written by older releases.
 *
 * The rebuild page gives a site's owner one address to send people to. It
 * serves payments taken by an older release that the app cannot refund. It
 * lists the rows the next run rewrites. The owner is the only one who knows
 * which provider took each of them. A site can change provider, so one page
 * of old rows can span several. */

import { logActivity } from "#db/activity-log.ts";
import { readPage } from "#db/fill-together.ts";
import { verifyOrRedirect } from "#features/admin/confirmation.ts";
import { defineAdminRoutes } from "#features/admin/route-tables.ts";
import {
  errorRedirect,
  htmlResponse,
  redirect,
} from "#features/http/response.ts";
import { authResponsePageRoute } from "#features/http/route-gates.ts";
import { compact } from "#fp";
import { t } from "#i18n";
import { formHandlerAt } from "#shared/app-forms.ts";
import { encodedAfter } from "#shared/encoded-after.ts";
import type { FormParams } from "#shared/form-data.ts";
import { requireRequestPrivateKey } from "#shared/session/private-key.ts";
import { isPaymentProvider } from "#types";
import {
  type LegacyPaymentReferencePreview,
  legacyPaymentReferenceCountPart,
  legacyPaymentReferencePage,
  legacyPaymentReferencePagePart,
  rebuildLegacyPaymentReferences,
  type StatedPaymentProviders,
} from "./db.ts";
import { adminMigrateRebuildPaymentsPage } from "./templates.tsx";

const REBUILD_PATH = "/admin/migrate/rebuild-payment-references";

/** The form field one row's provider choice arrives in. The session id is
 * escaped so a reference that carries a `&` or `=` cannot read as another
 * row's field. */
const providerField = encodedAfter("provider");

/** The provider the owner stated for each row that needs one. Null when a
 * row is left unstated: the run then fails rather than guessing. */
const statedProvidersFor = (
  form: FormParams,
  page: readonly LegacyPaymentReferencePreview[],
): StatedPaymentProviders | null => {
  const entries = rowsNeedingProvider(page).map((row) => {
    const stated = form.getString(providerField(row.paymentSessionId));
    return isPaymentProvider(stated)
      ? ([row.paymentSessionId, stated] as const)
      : null;
  });
  if (entries.some((entry) => entry === null)) return null;
  return new Map(compact(entries));
};

/** The rows whose provider the owner has to state: everything the page does
 * not already name. */
const rowsNeedingProvider = (
  page: readonly LegacyPaymentReferencePreview[],
): LegacyPaymentReferencePreview[] => page.filter((row) => !row.alreadyTagged);

const rebuildGetRoute = authResponsePageRoute(REBUILD_PATH)(
  async (session, _request, flash) => {
    const { page, remaining } = await readPage({
      page: legacyPaymentReferencePagePart(await requireRequestPrivateKey()),
      remaining: legacyPaymentReferenceCountPart(),
    });
    return htmlResponse(
      adminMigrateRebuildPaymentsPage(session, {
        error: flash.error,
        info: flash.info,
        page,
        remaining,
        success: flash.success,
      }),
    );
  },
);

const handleRebuildPost = formHandlerAt(REBUILD_PATH)(async ({ form }) => {
  const privateKey = await requireRequestPrivateKey();
  const page = await legacyPaymentReferencePage(privateKey);
  const providers = statedProvidersFor(form, page);
  if (providers === null) {
    return errorRedirect(REBUILD_PATH, t("migrate.rebuild.error_provider"));
  }
  const toTag = rowsNeedingProvider(page).length;
  const mismatch = verifyOrRedirect(
    form,
    String(toTag),
    REBUILD_PATH,
    t("migrate.rebuild.confirm_count_label"),
  );
  if (mismatch !== null) return mismatch;

  const { rebuilt, remaining, unqualifiedAttendees } =
    await rebuildLegacyPaymentReferences(providers, privateKey);
  await logActivity(
    t("migrate.rebuild.log_rebuilt", {
      count: rebuilt,
      unqualifiedAttendees,
    }),
  );
  return redirect(
    REBUILD_PATH,
    remaining === 0
      ? t("migrate.rebuild.flash_done", {
          count: rebuilt,
          unqualifiedAttendees,
        })
      : t("migrate.rebuild.flash_progress", {
          rebuilt,
          remaining,
          unqualifiedAttendees,
        }),
    true,
  );
});

export const adminHandlers = defineAdminRoutes({
  ...rebuildGetRoute,
  "POST /admin/migrate/rebuild-payment-references": handleRebuildPost,
});
