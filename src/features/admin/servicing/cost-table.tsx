// effects: pure
import type { ServicingCostRecord } from "#db/attendees/service-cost-legs.ts";
import { settingsRead } from "#db/settings/read.ts";
import { map } from "#fp";
import { t } from "#i18n";
import type { Child } from "#jsx/jsx-runtime.ts";
import type { AuthSession } from "#routes/auth.ts";
import { formatCurrency, toMajorUnits } from "#shared/currency.ts";
import {
  businessCostLedgerHref,
  listingLedgerHref,
} from "#shared/ledger-links.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { utcToLocalInput } from "#shared/timezone.ts";
import { SubmitButton } from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { PriceInput } from "#templates/components/price-input.tsx";
import { renderTable } from "#templates/components/table.tsx";
import {
  dateLabelColumn,
  translatedTableColumn,
} from "#templates/components/translated-table-column.ts";
import { isOwnerRole } from "#types";
import {
  costAmountAriaLabel,
  SERVICING_COSTS_ID,
  SERVICING_FIELDS,
  SERVICING_FORM_KIND_FIELD,
  SERVICING_FORM_KINDS,
  servicingCostRowId,
} from "./draft.ts";

type ServicingCostTableContext = {
  eventId: number;
  listingNames: ReadonlyMap<number, string>;
  session: AuthSession;
};

type CostRow = {
  amount: string;
  cost: ServicingCostRecord;
  ledgerHref: string | null;
  name: string;
};

const costListingDisplay = (
  cost: ServicingCostRecord,
  { eventId, listingNames, session }: ServicingCostTableContext,
): CostRow => {
  const listingName =
    cost.listingId === null
      ? t("servicing.other_business_cost")
      : listingNames.get(cost.listingId);
  return {
    amount: formatCurrency(cost.amount),
    cost,
    ledgerHref:
      !isOwnerRole(session.adminLevel) || listingName === undefined
        ? null
        : cost.listingId === null
          ? businessCostLedgerHref(eventId)
          : listingLedgerHref(cost.listingId),
    name: listingName ?? t("servicing.deleted_listing"),
  };
};

const CostRowForm = ({
  action,
  children,
  revision,
}: {
  action: string;
  children?: Child;
  revision: number;
}) => (
  <AdminPostForm action={action} layout="inline">
    <input
      name={SERVICING_FORM_KIND_FIELD}
      type="hidden"
      value={SERVICING_FORM_KINDS.correction}
    />
    <input
      name={SERVICING_FIELDS.costRevision}
      type="hidden"
      value={String(revision)}
    />
    {children}
  </AdminPostForm>
);

const costActions = ({ amount, cost, name }: CostRow, eventId: number) => {
  if (cost.amount === 0) {
    return <span class="muted">{t("servicing.cost_reversed_badge")}</span>;
  }
  const costPath = `/admin/servicing/${eventId}/cost/${cost.id}`;
  const id = String(cost.id);
  const target = (
    <span class="visually-hidden">
      {" "}
      {t("servicing.cost_action_for", { destination: name, id })}
    </span>
  );
  return (
    <>
      <CostRowForm action={costPath} revision={cost.revision}>
        <PriceInput
          ariaLabel={t("servicing.cost_amount_label", {
            id,
            label: costAmountAriaLabel(name, cost.memo),
          })}
          name={SERVICING_FIELDS.amount}
          value={toMajorUnits(cost.amount)}
        />
        <SubmitButton icon="save">
          {t("servicing.action.save_amount")}
          {target}
        </SubmitButton>
      </CostRowForm>
      <details>
        <summary>
          {t("servicing.action.reverse_cost")}
          {target}
        </summary>
        <p class="warning">
          {t("servicing.reverse_warning", { amount, destination: name })}
        </p>
        <CostRowForm action={`${costPath}/reverse`} revision={cost.revision}>
          <SubmitButton class="danger" icon="rotate-ccw">
            {t("servicing.action.confirm_reversal")}
            {target}
          </SubmitButton>
        </CostRowForm>
      </details>
    </>
  );
};

const servicingCostsTable = defineTable<CostRow, number>([
  translatedTableColumn("servicing.column.listing", ({ ledgerHref, name }) =>
    ledgerHref === null ? name : <a href={ledgerHref}>{name}</a>,
  ),
  dateLabelColumn("servicing.column.date", ({ cost }) =>
    utcToLocalInput(cost.date, settingsRead.timezone),
  ),
  translatedTableColumn("servicing.column.amount", (row) => row.amount, {
    class: "amount",
  }),
  translatedTableColumn("servicing.column.note", ({ cost }) => cost.memo),
  translatedTableColumn("servicing.column.actions", (row, eventId) => (
    <>
      {costActions(row, eventId)}
      {row.ledgerHref !== null && (
        <a href={row.ledgerHref}>{t("servicing.action.view_money_history")}</a>
      )}
    </>
  )),
]);

export const ServicingCosts = ({
  costs,
  ...context
}: ServicingCostTableContext & {
  costs: readonly ServicingCostRecord[];
}): JSX.Element | null => {
  if (costs.length === 0) return null;
  const rows = map((cost: ServicingCostRecord) =>
    costListingDisplay(cost, context),
  )(costs);
  return (
    <section id={SERVICING_COSTS_ID}>
      <h2>{t("servicing.recorded_costs")}</h2>
      {renderTable(servicingCostsTable, rows, {
        context: context.eventId,
        rowAttrs: ({ cost }) => ({ id: servicingCostRowId(cost.id) }),
      })}
    </section>
  );
};
