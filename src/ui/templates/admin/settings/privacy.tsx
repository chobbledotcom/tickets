// effects: pure
/**
 * Privacy page (owner-only).
 *
 * A short intro states the essentials: this is a ticketing system, not a CRM,
 * and a listing webhook connects external CRMs. Returning customers are
 * recognised by a one-way code, not stored email or phone. Below sit two
 * tools: orphan attendee cleanup and GDPR contact erasure.
 *
 * All copy lives in the privacy.* locale keys. The prose blocks are authored
 * as HTML there and rendered via <Raw>, matching the admin guide.
 */

import type { OrphanPaymentWorkPage } from "#db/orphan-attendees.ts";
import type { ProviderRefundCasePage } from "#db/provider-refund-cases.ts";
import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import { adminPattern } from "#shared/admin-surface.ts";
import { getFlashFormId } from "#shared/flash-context.ts";
import type { FlashFields } from "#shared/flash-fields.ts";
import { Flash } from "#shared/forms/flash.tsx";
import {
  getPrivacyEraseForm,
  PRIVACY_ERASE_FORM_ID,
} from "#shared/forms/privacy-erase.ts";
import { savedFormValue } from "#shared/forms/saved-data.ts";
import { ORPHAN_RETENTION_OPTIONS } from "#shared/orphan-retention.ts";
import { dataPageRenderer } from "#templates/admin/admin-page-spec.tsx";
import { ProviderRefundCaseQueue } from "#templates/admin/settings/provider-refund-cases.tsx";
import { WritableOnly } from "#templates/admin/writable-only.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { ProseHtml } from "#templates/components/prose-html.tsx";
import {
  choiceOptions,
  SelectField,
} from "#templates/components/select-field.tsx";

export type PrivacyPageData = {
  /** Bounded, PII-free cases whose provider outcome still needs attention. */
  providerRefundCases: ProviderRefundCasePage;
  /** Orphans available to ordinary cleanup, excluding protected payment work. */
  purgeableOrphanCount: number;
  /** Orphans retained because a payment still needs owner attention. */
  paymentWorkPage: OrphanPaymentWorkPage;
  /** Currently saved retention age (whole days, as a string). */
  orphanRetention: string;
  /** Whether automatic orphan purging is enabled. */
  autoPurgeOrphans: boolean;
} & FlashFields;

/** The "older than" age dropdown, current age pre-selected. */
const RetentionSelect = ({ selected }: { selected: string }): JSX.Element => (
  <label>
    {t("privacy.orphans.retention_label")}
    <SelectField
      name="retention"
      options={choiceOptions(ORPHAN_RETENTION_OPTIONS)}
      value={selected}
    />
  </label>
);

/** Tidy-up-orphans form: age + auto-purge toggle, with Save / Delete-now. */
const OrphansForm = ({
  orphanRetention,
  autoPurgeOrphans,
  paymentWorkPage,
  purgeableOrphanCount,
}: Pick<
  PrivacyPageData,
  | "orphanRetention"
  | "autoPurgeOrphans"
  | "paymentWorkPage"
  | "purgeableOrphanCount"
>): JSX.Element => (
  /* jscpd:ignore-start -- AdminPostForm prose opener matching lower section */
  <AdminPostForm
    action="/admin/privacy/orphans"
    id="privacy-orphans"
    legend={t("privacy.orphans.heading")}
  >
    <div class="prose">
      <Raw html={t("privacy.orphans.intro_html")} />
      {/* jscpd:ignore-end */}
      <p>
        {t("privacy.orphans.purgeable_count", {
          count: purgeableOrphanCount,
        })}
      </p>
      {(paymentWorkPage.attendeeIds.length > 0 ||
        paymentWorkPage.previousCursor !== null ||
        paymentWorkPage.nextCursor !== null) && (
        <section>
          <div class="prose">
            <h3>{t("privacy.orphans.payment_work_heading")}</h3>
            <p>{t("privacy.orphans.payment_work_intro")}</p>
          </div>
          {paymentWorkPage.attendeeIds.length > 0 ? (
            <ul>
              {paymentWorkPage.attendeeIds.map((attendeeId) => (
                <li>
                  <a href={`/admin/attendees/${attendeeId}`}>
                    {t("privacy.orphans.payment_work_link", {
                      id: attendeeId,
                    })}
                  </a>
                </li>
              ))}
            </ul>
          ) : (
            <p>{t("privacy.orphans.payment_work_empty_page")}</p>
          )}
          <nav class="pagination">
            {paymentWorkPage.previousCursor !== null ? (
              <a
                href={`/admin/privacy?work_before=${paymentWorkPage.previousCursor}`}
                rel="prev"
              >
                {t("privacy.orphans.payment_work_previous")}
              </a>
            ) : (
              <span />
            )}
            {paymentWorkPage.nextCursor !== null ? (
              <a
                href={`/admin/privacy?work_after=${paymentWorkPage.nextCursor}`}
                rel="next"
              >
                {t("privacy.orphans.payment_work_next")}
              </a>
            ) : (
              <span />
            )}
          </nav>
        </section>
      )}
    </div>
    <RetentionSelect selected={orphanRetention} />
    <label class="checkbox">
      <input
        checked={autoPurgeOrphans}
        name="autoPurge"
        type="checkbox"
        value="1"
      />{" "}
      {t("privacy.orphans.auto_label")}
    </label>
    <small>{t("privacy.orphans.auto_hint")}</small>
    <WritableOnly>
      <p class="actions">
        <button name="action" type="submit" value="save">
          {t("privacy.orphans.save_button")}
        </button>{" "}
        <button class="danger" name="action" type="submit" value="purge">
          {t("privacy.orphans.purge_button")}
        </button>
      </p>
    </WritableOnly>
  </AdminPostForm>
);

/** GDPR erasure form: pick email/phone, enter the value, delete the record. */
const EraseForm = (): JSX.Element => {
  const { renderField } = getPrivacyEraseForm();
  const channel =
    getFlashFormId() === PRIVACY_ERASE_FORM_ID
      ? savedFormValue("contactType")
      : "";
  return (
    <AdminPostForm
      action={adminPattern("privacyErase")}
      id={PRIVACY_ERASE_FORM_ID}
      legend={t("privacy.erase.heading")}
    >
      <div class="prose">
        <Raw html={t("privacy.erase.intro_html")} />
      </div>
      <Raw html={renderField("contactType", channel)} />
      <Raw html={renderField("identifier")} />
      <WritableOnly>
        <button class="danger" type="submit">
          {t("privacy.erase.button")}
        </button>
      </WritableOnly>
    </AdminPostForm>
  );
};

export const adminPrivacyPage = dataPageRenderer(
  "privacy",
  "privacy.title",
  (data: PrivacyPageData) => (
    <>
      {getFlashFormId() !== PRIVACY_ERASE_FORM_ID && <Flash {...data} />}

      <OrphansForm
        autoPurgeOrphans={data.autoPurgeOrphans}
        orphanRetention={data.orphanRetention}
        paymentWorkPage={data.paymentWorkPage}
        purgeableOrphanCount={data.purgeableOrphanCount}
      />

      <EraseForm />

      <ProseHtml html={t("privacy.intro_html")} />

      <ProviderRefundCaseQueue page={data.providerRefundCases} />
    </>
  ),
  true,
);
