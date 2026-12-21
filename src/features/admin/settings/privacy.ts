/**
 * Privacy page routes (owner-only).
 *
 * Hosts the data-minimisation tools described in plain language on the page.
 * The tools purge orphaned attendee records (records left with no listing
 * booking). They toggle whether that purge runs automatically. They also
 * perform a GDPR erasure of one contact's recognition record by email or
 * phone.
 */

import { assert } from "@std/assert";
import { logActivity } from "#db/activity-log.ts";
import { contactHash, forgetContact } from "#db/contact-preferences.ts";
import {
  countPurgeableOrphanedAttendees,
  getOrphanPaymentWorkPage,
  purgeOrphanedAttendees,
} from "#db/orphan-attendees.ts";
import { resolveProviderRefundCase } from "#db/provider-refund-case-resolution.ts";
import {
  listProviderRefundCases,
  loadProviderRefundCase,
  type ProviderRefundCase,
} from "#db/provider-refund-cases.ts";
import { settings } from "#db/settings.ts";
import { t } from "#i18n";
import { refundEvidenceActionAllowed } from "#payment/refund-authority-lifecycle.ts";
import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import { settingsChanged } from "#routes/admin/settings/helpers.ts";
import { applyFlash } from "#routes/csrf.ts";
import {
  adminRedirect,
  errorRedirect,
  htmlResponse,
  infoRedirect,
  notFoundResponse,
  redirect,
} from "#routes/response.ts";
import {
  authResponsePageRoute,
  formPolicyAt,
  pageGuardAt,
} from "#routes/route-gates.ts";
import { getSearchParam } from "#routes/url.ts";
import { adminPattern } from "#shared/admin-surface.ts";
import { createAuthedFormRoute } from "#shared/app-forms.ts";
import {
  getPrivacyEraseForm,
  getPrivacyOrphansForm,
  getPrivacyRefundCaseForm,
  PURGE_ACTION,
  REFUND_CHECK,
  REFUND_OWNER_CHOICES,
} from "#shared/forms/privacy.ts";
import { nowIso, nowMs } from "#shared/now.ts";
import { orphanRetentionCutoffIso } from "#shared/orphan-retention.ts";
import { readProviderRefundCursor } from "#shared/provider-refund-cursor.ts";
import {
  type OwnerRecoveryRefundTarget,
  type ProviderRefundResult,
  requestProviderRefund,
} from "#shared/provider-refunds.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { reviewedSettings } from "#shared/settings/review.ts";
import { parseNonNegativeInt } from "#shared/validation/number.ts";
import { adminPrivacyPage } from "#templates/admin/settings/privacy.tsx";
import { adminProviderRefundCasePage } from "#templates/admin/settings/provider-refund-cases.tsx";

const PRIVACY_PATH = adminPattern("privacy");
const REFUND_CASE_PATTERN = adminPattern("privacyRefund");
const refundCasePath = (id: number): string => `${PRIVACY_PATH}/refunds/${id}`;
const refundCaseChanged = (id: number): Response =>
  errorRedirect(
    refundCasePath(id),
    t("privacy.refunds.changed"),
    undefined,
    409,
  );

/** GET /admin/privacy — explainer plus the orphan-purge and erasure forms. */
const paymentWorkCursor = (request: Request) => {
  const after = parseNonNegativeInt(getSearchParam(request, "work_after"));
  const before = parseNonNegativeInt(getSearchParam(request, "work_before"));
  if (after !== null && before === null) return { after } as const;
  if (before !== null && after === null) return { before } as const;
  return {};
};

const privacyGetRoute = authResponsePageRoute(PRIVACY_PATH)(
  async (session, request, flash) => {
    const refundCursor = new URL(request.url).searchParams.get("refund_after");
    const refundAfter =
      refundCursor === null
        ? undefined
        : await readProviderRefundCursor(refundCursor);
    if (refundAfter === null) {
      return htmlResponse(t("privacy.refunds.invalid_cursor"), 400);
    }
    const [purgeableOrphanCount, paymentWorkPage, providerRefundCases] =
      await Promise.all([
        countPurgeableOrphanedAttendees(nowIso()),
        getOrphanPaymentWorkPage(paymentWorkCursor(request)),
        listProviderRefundCases(refundAfter),
      ]);
    return htmlResponse(
      adminPrivacyPage(session, {
        autoPurgeOrphans: settings.autoPurgeOrphans,
        error: flash.error,
        info: flash.info,
        orphanRetention: settings.orphanPurgeRetention,
        paymentWorkPage,
        providerRefundCases,
        purgeableOrphanCount,
        success: flash.success,
      }),
    );
  },
);

type RefundCaseRoute = (
  request: Request,
  params: { id: number },
) => Promise<Response>;

const handleRefundCaseGet: RefundCaseRoute = (request, { id }) =>
  pageGuardAt(REFUND_CASE_PATTERN)(request, async (session) => {
    const refundCase = await loadProviderRefundCase(
      id,
      await requireRequestPrivateKey(),
    );
    return refundCase === null
      ? notFoundResponse()
      : htmlResponse(
          adminProviderRefundCasePage(session, refundCase, applyFlash(request)),
        );
  });

type ExistingProviderRefundResult = Exclude<
  ProviderRefundResult,
  { kind: "changed" | "unchanged" }
>;

/* jscpd:ignore-start -- one-line predicate delegation coincidence */
const mayCheckProvider = (refundCase: ProviderRefundCase): boolean =>
  refundEvidenceActionAllowed(refundCase.state, "check_provider");
/* jscpd:ignore-end */

const CHECK_STOP_COPY = {
  needs_owner_choice: {
    log: "privacy.refunds.log_choice_opened",
    message: "privacy.refunds.choice_opened",
    status: 409,
  },
  needs_provider_check: {
    log: "privacy.refunds.log_recheck_needed",
    message: "privacy.refunds.recheck_needed",
    status: 502,
  },
  pending: null,
  ready: null,
  returned: null,
  withheld: {
    log: "privacy.refunds.log_unreadable",
    message: "privacy.refunds.unreadable",
    status: 502,
  },
} as const satisfies Record<
  ExistingProviderRefundResult["kind"],
  {
    readonly log: string;
    readonly message: string;
    readonly status: number;
  } | null
>;

const checkProviderAgain = async (
  id: number,
  revision: number,
): Promise<Response> => {
  const refundCase = await loadProviderRefundCase(
    id,
    await requireRequestPrivateKey(),
  );
  if (refundCase === null) return notFoundResponse();
  if (!mayCheckProvider(refundCase)) {
    return refundCaseChanged(id);
  }
  const sendsReadyRefund = refundCase.state === "ready";
  if (!sendsReadyRefund && refundCase.revision !== revision) {
    return refundCaseChanged(id);
  }
  const target = {
    authority: { id, revision },
    evidence: { kind: "read_provider" },
    mode: "send",
    reference: refundCase.reference,
  } satisfies OwnerRecoveryRefundTarget;
  const result = sendsReadyRefund
    ? await requestProviderRefund(target)
    : await requestProviderRefund({
        evidence: { kind: "read_provider" },
        mode: "observe_only",
        reference: refundCase.reference,
      });
  if (result.kind === "changed") {
    return refundCaseChanged(id);
  }
  assert(
    result.kind !== "unchanged",
    "Existing refund recovery lost its durable authority",
  );
  const stopped = CHECK_STOP_COPY[result.kind];
  if (stopped !== null) {
    await logActivity(t(stopped.log, { id }));
    return errorRedirect(
      refundCasePath(id),
      t(stopped.message),
      undefined,
      stopped.status,
    );
  }
  await logActivity(
    t(
      sendsReadyRefund
        ? "privacy.refunds.log_continued"
        : "privacy.refunds.log_checked",
      { id },
    ),
  );
  return redirect(
    refundCasePath(id),
    t(
      sendsReadyRefund
        ? "privacy.refunds.continued"
        : "privacy.refunds.checked",
    ),
    true,
  );
};

const handleRefundCasePost: RefundCaseRoute = createAuthedFormRoute({
  auth: formPolicyAt(REFUND_CASE_PATTERN),
  errorRedirect: ({ params }) => refundCasePath(params.id),
  form: getPrivacyRefundCaseForm,
  onValid: async ({ params: { id }, values: { choice, revision } }) => {
    if (choice === REFUND_CHECK) {
      return await checkProviderAgain(id, revision);
    }
    const result = await resolveProviderRefundCase({
      activityMessage: t(REFUND_OWNER_CHOICES[choice].log, { id }),
      choice,
      id,
      privateKey: await requireRequestPrivateKey(),
      revision,
    });
    if (result === "missing") return notFoundResponse();
    if (result === "changed") {
      return refundCaseChanged(id);
    }
    return adminRedirect("privacy", {}, t("privacy.refunds.resolved"), true);
  },
});

/** Redirect back to the privacy page with a flash message. */
const privacyRedirect = (message: string, ok: boolean): Response =>
  adminRedirect("privacy", {}, message, ok);

/**
 * POST /admin/privacy/orphans — save the retention age and auto-purge toggle.
 * The "Delete now" button additionally purges matching records immediately.
 * The "Save" button only stores the settings.
 */
const handleOrphansPost = createAuthedFormRoute({
  auth: formPolicyAt("/admin/privacy/orphans"),
  errorRedirect: PRIVACY_PATH,
  form: getPrivacyOrphansForm,
  formId: "privacy-orphans",
  onValid: async ({ form, values: { action, autoPurge, retention } }) => {
    const saved = await settings.update.orphanPolicy(
      reviewedSettings(form),
      retention,
      autoPurge,
    );
    if (!saved) return settingsChanged(PRIVACY_PATH, "privacy-orphans");

    if (action === PURGE_ACTION) {
      const deleted = await purgeOrphanedAttendees(
        orphanRetentionCutoffIso(retention, nowMs()),
      );
      await logActivity(t("privacy.orphans.log_purged", { count: deleted }));
      return privacyRedirect(
        t("privacy.orphans.flash_purged", { count: deleted }),
        true,
      );
    }
    return privacyRedirect(t("privacy.orphans.flash_saved"), true);
  },
});

/**
 * POST /admin/privacy/erase — delete one contact's recognition record, found
 * by hashing the entered email or phone the same way bookings record it.
 */
const handleErasePost = createAuthedFormRoute({
  auth: formPolicyAt("/admin/privacy/erase"),
  errorRedirect: PRIVACY_PATH,
  form: getPrivacyEraseForm,
  formId: "privacy-erase",
  onValid: async ({ values: { contactType, identifier } }) => {
    const deleted = await forgetContact(
      await contactHash(contactType, identifier),
    );
    if (deleted === 0) {
      return infoRedirect(PRIVACY_PATH, t("privacy.erase.flash_none"));
    }
    await logActivity(t("privacy.erase.log_done"));
    return adminRedirect("privacy", {}, t("privacy.erase.flash_done"), true);
  },
});

/** Privacy routes */
export const adminHandlers = defineAdminRoutes({
  ...privacyGetRoute,
  "GET /admin/privacy/refunds/:id": handleRefundCaseGet,
  "POST /admin/privacy/erase": handleErasePost,
  "POST /admin/privacy/orphans": handleOrphansPost,
  "POST /admin/privacy/refunds/:id": handleRefundCasePost,
});
