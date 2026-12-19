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

import type { ContactChannel } from "#db/contact-preferences.ts";
import type { OrphanPaymentWorkPage } from "#db/orphan-attendees.ts";
import type { ProviderRefundCasePage } from "#db/provider-refund-cases.ts";
import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import type { FlashFields } from "#shared/flash-fields.ts";
import { Flash } from "#shared/forms/flash.tsx";
import { CONTACT_CHANNEL_LABELS } from "#shared/forms/privacy.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { ORPHAN_RETENTION_OPTIONS } from "#shared/orphan-retention.ts";
import { dataPageRenderer } from "#templates/admin/admin-page-spec.tsx";
import { ProviderRefundCaseQueue } from "#templates/admin/settings/provider-refund-cases.tsx";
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
        value="true"
      />{" "}
      {t("privacy.orphans.auto_label")}
    </label>
    <small>{t("privacy.orphans.auto_hint")}</small>
    <p class="actions">
      <button name="action" type="submit" value="save">
        {t("privacy.orphans.save_button")}
      </button>{" "}
      <button class="danger" name="action" type="submit" value="purge">
        {t("privacy.orphans.purge_button")}
      </button>
    </p>
  </AdminPostForm>
);

/** GDPR erasure form: pick email/phone, enter the value, delete the record. */
const EraseForm = (): JSX.Element => (
  <AdminPostForm
    action="/admin/privacy/erase"
    id="privacy-erase"
    legend={t("privacy.erase.heading")}
  >
    <div class="prose">
      <Raw html={t("privacy.erase.intro_html")} />
    </div>
    <label>
      {t("privacy.erase.type_label")}
      <SelectField
        name="contactType"
        options={(
          Object.entries(CONTACT_CHANNEL_LABELS) as [ContactChannel, string][]
        ).map(([value, labelKey]) => ({ label: t(labelKey), value }))}
        value=""
      />
    </label>
    <label>
      {t("privacy.erase.identifier_label")}
      <input maxlength={MAX_INPUT_LENGTH} name="identifier" type="text" />
      <small>{t("privacy.erase.identifier_hint")}</small>
    </label>
    <button class="danger" type="submit">
      {t("privacy.erase.button")}
    </button>
  </AdminPostForm>
);

export const adminPrivacyPage = dataPageRenderer(
  "privacy",
  "privacy.title",
  (data: PrivacyPageData) => (
    <>
      <Flash {...data} />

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
