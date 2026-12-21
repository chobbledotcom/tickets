// effects: pure
import { mapNotNullish } from "#fp";
import { t } from "#i18n";
import type { AdminDestinationId } from "#shared/admin-surface.ts";
import type { FormParams } from "#shared/form-data.ts";
import { hiddenInputs } from "#shared/forms/hidden-inputs.tsx";
import type {
  ImpactOrder,
  LinkReview,
} from "#shared/stock/catalogue-impact.ts";
import { defineTable } from "#shared/tables/definition.ts";
import {
  FormHeader,
  renderAdminPageSpec,
} from "#templates/admin/admin-page-spec.tsx";
import { StockBookingSection } from "#templates/admin/attendee-detail.tsx";
import { stockCountColumn } from "#templates/admin/stock/shared.tsx";
import { SubmitButton } from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { Panel } from "#templates/components/dashboard.tsx";
import { ErrorAlert } from "#templates/components/error.tsx";
import { renderStackedTable } from "#templates/components/table.tsx";
import {
  labelColumn,
  translatedTableColumn,
} from "#templates/components/translated-table-column.ts";
import type { AdminSession } from "#types";

const changesTable = defineTable<ImpactOrder["changes"][number]>([
  labelColumn(
    "stock.item.kind",
    { item: "stock.listing_stock.item", pool: "stock.item.pool" },
    (row) => row.resourceKind,
  ),
  translatedTableColumn("common.name", (row) => row.resourceName),
  stockCountColumn("stock.impact.before", "beforeRequired"),
  stockCountColumn("stock.impact.after", "afterRequired"),
  stockCountColumn("stock.impact.assigned_before", "beforeAssigned"),
  stockCountColumn("stock.impact.assigned_after", "afterAssigned"),
]);

const bookingChanges = (order: ImpactOrder) => (
  <StockBookingSection
    attendeeId={order.attendeeId}
    booking={order}
    bookingId={order.listingAttendeeId}
  >
    {renderStackedTable(changesTable, order.changes)}
  </StockBookingSection>
);

const LINK_INPUTS = [
  "listingId",
  "stockItemId",
  "poolId",
  "accessoryItemId",
  "quantityRequired",
  "requiredInKit",
  "packedInsideParent",
  "from",
];

const linkFields = (form: FormParams) =>
  mapNotNullish((name: string) => {
    const value = form.get(name);
    return value === null ? null : ([name, value] as const);
  })(LINK_INPUTS);

type ImpactPage = {
  action: string;
  form: FormParams;
  impact: LinkReview;
  returnPath: string;
  route: AdminDestinationId;
  session: AdminSession;
};

const changeLabels = {
  stock_item_accessories: {
    attach: "stock.impact.attach_part",
    detach: "stock.impact.detach_part",
  },
  stock_item_listings: {
    attach: "stock.impact.attach_item",
    detach: "stock.impact.detach_item",
  },
  stock_pool_listings: {
    attach: "stock.impact.attach_pool",
    detach: "stock.impact.detach_pool",
  },
} as const;

const proposedChange = ({
  table,
  itemName,
  targetName,
  quantityRequired,
}: LinkReview) => {
  const labels = changeLabels[table];
  return t(quantityRequired === 0 ? labels.detach : labels.attach, {
    count: quantityRequired,
    item: itemName,
    target: targetName,
  });
};

const reviewBody = ({ action, form, impact, returnPath }: ImpactPage) => (
  <div class="record-sheet-document stock-work">
    <FormHeader title={t("stock.impact.heading")} />
    <Panel
      footer={
        <AdminPostForm action={action} class="actions" layout="inline">
          {hiddenInputs([
            ...linkFields(form),
            ["confirmImpact", impact.confirmImpact],
          ])}
          <SubmitButton icon="check">{t("stock.impact.confirm")}</SubmitButton>
          <a href={returnPath}>{t("common.cancel")}</a>
        </AdminPostForm>
      }
      title={t("stock.impact.proposal")}
    >
      <strong>{proposedChange(impact)}</strong>
      {impact.messageKey === "stock.impact.changed" ? (
        <ErrorAlert>{t(impact.messageKey)}</ErrorAlert>
      ) : (
        <p>{t(impact.messageKey)}</p>
      )}
      {impact.affectedOrders.map(bookingChanges)}
    </Panel>
  </div>
);

export const stockImpactPage = (page: ImpactPage): string =>
  renderAdminPageSpec({
    body: reviewBody(page),
    guide: "warehouse",
    route: page.route,
    session: page.session,
    title: t("stock.impact.heading"),
  });
