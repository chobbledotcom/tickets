// effects: pure
import type {
  ProviderRefundCase,
  ProviderRefundCasePage,
} from "#db/provider-refund-cases.ts";
import { t } from "#i18n";
import type { RefundOwnerChoiceName } from "#payment/refund-authority-choice.ts";
import type { RefundOwnerChoiceReason } from "#payment/refund-authority-state.ts";
import {
  refundChoiceTarget,
  refundNodeSendsMoney,
} from "#payment/refund-machine-spec.ts";
import { formatCurrency } from "#shared/currency.ts";
import type { FlashFields } from "#shared/flash-fields.ts";
import { Flash } from "#shared/forms/flash.tsx";
import { PAYMENT_PROVIDERS } from "#shared/payment-providers.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { WritableLink, WritableOnly } from "#templates/admin/writable-only.tsx";
import { AdminFieldset } from "#templates/components/admin-fieldset.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { ProseIntro } from "#templates/components/prose-intro.tsx";
import { RadioOption } from "#templates/components/radio-option.tsx";
import type { AdminSession } from "#types";

const CASE_PATH = "/admin/privacy/refunds";

/* jscpd:ignore-start -- static refund state label lookup tables, not code */
const STATE_LABELS = {
  completed: "privacy.refunds.state.completed",
  needs_owner_choice: "privacy.refunds.state.needs_owner_choice",
  needs_provider_check: "privacy.refunds.state.needs_provider_check",
  observing: "privacy.refunds.state.observing",
  ready: "privacy.refunds.state.ready",
  send_armed: "privacy.refunds.state.send_armed",
} as const satisfies Record<ProviderRefundCase["state"], string>;

const REASON_LABELS = {
  possibly_sent: "privacy.refunds.reason.possibly_sent",
  provider_conflict: "privacy.refunds.reason.provider_conflict",
  provider_rejected: "privacy.refunds.reason.provider_rejected",
  provider_unreadable: "privacy.refunds.reason.provider_unreadable",
  replay_window_expired: "privacy.refunds.reason.replay_window_expired",
} as const satisfies Record<RefundOwnerChoiceReason, string>;

const STATE_EXPLANATIONS = {
  completed: "privacy.refunds.explanation.completed",
  needs_owner_choice: "privacy.refunds.choice_intro",
  needs_provider_check: "privacy.refunds.explanation.needs_provider_check",
  observing: "privacy.refunds.explanation.observing",
  ready: "privacy.refunds.explanation.ready",
  send_armed: "privacy.refunds.explanation.send_armed",
} as const satisfies Record<ProviderRefundCase["state"], string>;
/* jscpd:ignore-end */

const stateLabel = (state: ProviderRefundCase["state"]): string =>
  t(STATE_LABELS[state]);

const formattedMoney = ({
  amount,
  currency,
}: ProviderRefundCase["captured"]): string =>
  `${formatCurrency(amount, currency)} ${currency}`;

/** The money an owner needs in view before acting: the capture, what the
 * provider returned, and — when only part came back — the part that did not. */
const detailMoneyRows = (
  refundCase: ProviderRefundCase,
): readonly (readonly [string, ProviderRefundCase["captured"]])[] => {
  const rows: (readonly [string, ProviderRefundCase["captured"]])[] = [
    ["privacy.refunds.amount", refundCase.captured],
  ];
  if (refundCase.refunded.amount > 0) {
    rows.push(["privacy.refunds.returned_amount", refundCase.refunded]);
    const notReturned = refundCase.captured.amount - refundCase.refunded.amount;
    if (notReturned > 0) {
      rows.push([
        "privacy.refunds.not_returned_amount",
        {
          amount: notReturned,
          currency: refundCase.captured.currency,
        },
      ]);
    }
  }
  return rows;
};

/** The bounded refund-recovery queue. Its rows contain no reversible payment
 * reference, so rendering this list never needs the owner's private key. */
export const ProviderRefundCaseQueue = ({
  page,
}: {
  page: ProviderRefundCasePage;
}): JSX.Element | null =>
  page.cases.length === 0 ? null : (
    <section id="refund-recovery">
      <ProseIntro
        heading={t("privacy.refunds.heading")}
        intro={t("privacy.refunds.intro")}
      />
      <ul>
        {page.cases.map((refundCase) => (
          <li>
            <strong>{PAYMENT_PROVIDERS[refundCase.provider].label}</strong>
            {` · ${formattedMoney(refundCase.captured)}`}
            {` · ${stateLabel(refundCase.state)} · `}
            <WritableLink href={`${CASE_PATH}/${refundCase.id}`}>
              {t("privacy.refunds.open", { id: refundCase.id })}
            </WritableLink>
          </li>
        ))}
      </ul>
      {page.nextCursor !== null && (
        <p>
          <a
            href={`/admin/privacy?refund_after=${encodeURIComponent(
              page.nextCursor,
            )}`}
            rel="next"
          >
            {t("privacy.refunds.next")}
          </a>
        </p>
      )}
    </section>
  );

type Choice = {
  readonly label: string;
  readonly value: string;
};

type RefundCaseFormSchema = {
  readonly danger: boolean;
  readonly id: string;
  readonly submit: string;
} & (
  | {
      readonly choices: readonly Choice[];
      readonly kind: "choices";
      readonly legend: string;
    }
  | { readonly choice: "check_again"; readonly kind: "check" }
);

const checkForm = (
  id: string,
  submit: string,
  danger: boolean,
): RefundCaseFormSchema => ({
  choice: "check_again",
  danger,
  id,
  kind: "check",
  submit,
});

const OWNER_CHOICE_OPTIONS = {
  provider_confirmed_not_sent: {
    label: "privacy.refunds.choice_not_sent",
    value: "provider_confirmed_not_sent",
  },
  provider_confirmed_returned: {
    label: "privacy.refunds.choice_returned",
    value: "provider_confirmed_returned",
  },
} as const satisfies Record<RefundOwnerChoiceName, Choice>;

const ownerChoiceForm = (
  choices: readonly RefundOwnerChoiceName[],
): RefundCaseFormSchema => ({
  choices: choices.map((choice) => OWNER_CHOICE_OPTIONS[choice]),
  // An answer is a money action when it puts the record back on a node the
  // machine may send from — "not sent" re-queues the refund for sending.
  danger: choices.some((choice) =>
    refundNodeSendsMoney(refundChoiceTarget(choice)),
  ),
  id: "refund-recovery",
  kind: "choices",
  legend: "privacy.refunds.choice_legend",
  submit: "privacy.refunds.submit",
});

type AutomaticCaseState = Exclude<
  ProviderRefundCase["state"],
  "needs_owner_choice" | "needs_provider_check"
>;

const AUTOMATIC_CASE_FORMS = {
  completed: {
    choices: [
      {
        label: "privacy.refunds.recorded_choice",
        value: "money_recorded",
      },
    ],
    danger: false,
    id: "refund-recorded",
    kind: "choices",
    legend: "privacy.refunds.recorded_legend",
    submit: "privacy.refunds.recorded_submit",
  },
  observing: checkForm(
    "refund-check-observing",
    "privacy.refunds.check_again",
    false,
  ),
  // The ready button runs the engine in "send" mode, so its danger is the
  // machine's own answer; every other check reads evidence only.
  ready: checkForm(
    "refund-send-ready",
    "privacy.refunds.send_ready",
    refundNodeSendsMoney("ready"),
  ),
  send_armed: checkForm(
    "refund-check-armed",
    "privacy.refunds.check_again",
    false,
  ),
} as const satisfies Record<AutomaticCaseState, RefundCaseFormSchema>;

const formFor = (refundCase: ProviderRefundCase): RefundCaseFormSchema =>
  refundCase.state === "needs_owner_choice"
    ? ownerChoiceForm(refundCase.choices)
    : refundCase.state === "needs_provider_check"
      ? checkForm("refund-check-conflict", "privacy.refunds.check_again", false)
      : AUTOMATIC_CASE_FORMS[refundCase.state];

const RefundCaseForm = ({
  refundCase,
}: {
  refundCase: ProviderRefundCase;
}): JSX.Element => {
  const form = formFor(refundCase);
  return (
    <WritableOnly>
      <AdminPostForm
        action={`${CASE_PATH}/${refundCase.id}`}
        id={form.id}
        layout={form.kind === "check" ? "inline" : "sections"}
      >
        <input name="revision" type="hidden" value={refundCase.revision} />
        {form.kind === "check" ? (
          <input name="choice" type="hidden" value={form.choice} />
        ) : (
          <AdminFieldset
            className="radios admin-form-section"
            legend={t(form.legend)}
          >
            {form.choices.map((choice) => (
              <RadioOption
                checked={false}
                name="choice"
                required
                value={choice.value}
              >
                {t(choice.label)}
              </RadioOption>
            ))}
          </AdminFieldset>
        )}
        <p class="actions">
          <button class={form.danger ? "danger" : undefined} type="submit">
            {t(form.submit)}
          </button>
        </p>
      </AdminPostForm>
    </WritableOnly>
  );
};

/** One refund decision. Loading this page opens exactly its one owner-sealed
 * provider reference; the queue above stays blind. */
export const adminProviderRefundCasePage = (
  session: AdminSession,
  refundCase: ProviderRefundCase,
  flash: FlashFields,
): string =>
  renderAdminPageSpec({
    body: (
      <>
        <Flash error={flash.error} info={flash.info} success={flash.success} />
        <div class="prose">
          <p>
            <a href="/admin/privacy">← {t("common.back")}</a>
          </p>
          <dl>
            <dt>{t("privacy.refunds.provider")}</dt>
            <dd>{PAYMENT_PROVIDERS[refundCase.provider].label}</dd>
            <dt>{t("privacy.refunds.reference")}</dt>
            <dd>{refundCase.reference.reference}</dd>
            {detailMoneyRows(refundCase).map(([label, value]) => (
              <>
                <dt>{t(label)}</dt>
                <dd>{formattedMoney(value)}</dd>
              </>
            ))}
            <dt>{t("common.status")}</dt>
            <dd>{stateLabel(refundCase.state)}</dd>
            {refundCase.reason !== null && (
              <>
                <dt>{t("privacy.refunds.reason")}</dt>
                <dd>{t(REASON_LABELS[refundCase.reason])}</dd>
              </>
            )}
          </dl>
          <p>{t(STATE_EXPLANATIONS[refundCase.state])}</p>
          <RefundCaseForm refundCase={refundCase} />
        </div>
      </>
    ),
    route: "privacy",
    session,
    title: t("privacy.refunds.detail_title", { id: refundCase.id }),
  });
