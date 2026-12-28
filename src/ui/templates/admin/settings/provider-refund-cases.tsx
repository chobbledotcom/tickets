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
import { getPrivacyRefundCaseForm } from "#shared/forms/privacy.ts";
import { PAYMENT_PROVIDERS } from "#shared/payment-providers.ts";
import {
  REFUND_OWNER_CHOICES,
  REFUND_RECORDED,
} from "#shared/provider-refund-choices.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { WritableLink } from "#templates/admin/writable-only.tsx";
import { SubmitRow } from "#templates/components/actions.tsx";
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

type MoneyRow = readonly [string, ProviderRefundCase["captured"]];

const refundedMoneyRows = (
  refundCase: ProviderRefundCase,
): readonly MoneyRow[] => {
  if (refundCase.refunded.amount <= 0) return [];
  const notReturned = refundCase.captured.amount - refundCase.refunded.amount;
  return [
    ["privacy.refunds.returned_amount", refundCase.refunded],
    ...(notReturned > 0
      ? [
          [
            "privacy.refunds.not_returned_amount",
            {
              amount: notReturned,
              currency: refundCase.captured.currency,
            },
          ] as const,
        ]
      : []),
  ];
};

const detailMoneyRows = (
  refundCase: ProviderRefundCase,
): readonly MoneyRow[] => [
  ["privacy.refunds.amount", refundCase.captured],
  ...refundedMoneyRows(refundCase),
];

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

type RefundCaseFormSchema = {
  readonly danger: boolean;
  readonly id: string;
} & (
  | {
      readonly choices: readonly (keyof typeof REFUND_OWNER_CHOICES)[];
      readonly kind: "choices";
      readonly legend?: string;
      readonly submit: string;
    }
  | { readonly kind: "check"; readonly submit?: string }
);

const checkForm = (id: string): RefundCaseFormSchema => ({
  danger: false,
  id,
  kind: "check",
});

const ownerChoiceForm = (
  choices: readonly RefundOwnerChoiceName[],
): RefundCaseFormSchema => ({
  choices,
  // An answer is a money action when it moves the record to a sending node.
  // "Not sent" re-queues the refund for sending.
  danger: choices.some((choice) =>
    refundNodeSendsMoney(refundChoiceTarget(choice)),
  ),
  id: "refund-recovery",
  kind: "choices",
  submit: "privacy.refunds.submit",
});

type AutomaticCaseState = Exclude<
  ProviderRefundCase["state"],
  "needs_owner_choice"
>;

const AUTOMATIC_CASE_FORMS = {
  completed: {
    choices: [REFUND_RECORDED],
    danger: false,
    id: "refund-recorded",
    kind: "choices",
    legend: "privacy.refunds.recorded_legend",
    submit: "privacy.refunds.recorded_submit",
  },
  needs_provider_check: checkForm("refund-check-conflict"),
  observing: checkForm("refund-check-observing"),
  // The ready button runs the engine in "send" mode, so its danger is the
  // machine's own answer. Every other check reads evidence only.
  ready: {
    danger: refundNodeSendsMoney("ready"),
    id: "refund-send-ready",
    kind: "check",
    submit: "privacy.refunds.send_ready",
  },
  send_armed: checkForm("refund-check-armed"),
} as const satisfies Record<AutomaticCaseState, RefundCaseFormSchema>;

const formFor = (refundCase: ProviderRefundCase): RefundCaseFormSchema =>
  refundCase.state === "needs_owner_choice"
    ? ownerChoiceForm(refundCase.choices)
    : AUTOMATIC_CASE_FORMS[refundCase.state];

const RefundCaseForm = ({
  refundCase,
}: {
  refundCase: ProviderRefundCase;
}): JSX.Element => {
  const form = formFor(refundCase);
  const [revision, choice] = getPrivacyRefundCaseForm().fields;
  const [check] = choice.options;
  return (
    <AdminPostForm
      action={`${CASE_PATH}/${refundCase.id}`}
      hideWhenBlocked
      id={form.id}
      layout={form.kind === "check" ? "inline" : "sections"}
    >
      <input
        name={revision.name}
        type={revision.type}
        value={refundCase.revision}
      />
      {form.kind === "check" ? (
        <input name={choice.name} type="hidden" value={check.value} />
      ) : (
        <AdminFieldset
          className="radios admin-form-section"
          legend={form.legend ? t(form.legend) : choice.label}
        >
          {form.choices.map((value) => (
            <RadioOption
              checked={false}
              name={choice.name}
              required={choice.required}
              value={value}
            >
              {t(REFUND_OWNER_CHOICES[value].label)}
            </RadioOption>
          ))}
        </AdminFieldset>
      )}
      <SubmitRow
        danger={form.danger}
        labelKey={form.submit ?? "privacy.refunds.check_again"}
      />
    </AdminPostForm>
  );
};

/** One refund decision. Loading this page opens exactly its one owner-sealed
 * provider reference. The queue above stays blind. */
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
