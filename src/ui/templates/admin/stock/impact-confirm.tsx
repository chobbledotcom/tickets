// effects: pure
import { mapNotNullish } from "#fp";
import { t } from "#i18n";
import type { AdminDestinationId } from "#shared/admin-surface.ts";
import type { FormParams } from "#shared/form-data.ts";
import { hiddenInputs } from "#shared/forms/hidden-inputs.tsx";
import type {
  ImpactOrder,
  ImpactRefusal,
} from "#shared/stock/catalogue-impact.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { SubmitButton } from "#templates/components/actions.tsx";
import { renderTable } from "#templates/components/table.tsx";
import {
  labelColumn,
  quantityColumn,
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
  quantityColumn("stock.impact.before", (row) => row.beforeRequired),
  quantityColumn("stock.impact.after", (row) => row.afterRequired),
]);

const bookingChanges = ({
  attendeeId,
  changes,
  listingAttendeeId,
  listingName,
  quantity,
}: ImpactOrder) => (
  <section class="panel-subsection" data-booking-id={listingAttendeeId}>
    <h2>
      {t("stock.booking.title", {
        id: String(listingAttendeeId),
        listing: listingName,
      })}
    </h2>
    <p>
      {t("stock.impact.attendee", { count: quantity, id: String(attendeeId) })}
    </p>
    {renderTable(changesTable, changes)}
  </section>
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
  impact: ImpactRefusal;
  returnPath: string;
  route: AdminDestinationId;
  session: AdminSession;
};

const reviewFields = ({ form, impact, returnPath }: ImpactPage) => (
  <>
    <p>
      {form.has("confirmImpact")
        ? t("stock.impact.changed")
        : t("stock.impact.required")}
    </p>
    {impact.affectedOrders.map(bookingChanges)}
    {hiddenInputs([
      ...linkFields(form),
      ["confirmImpact", impact.confirmImpact],
    ])}
    <p class="actions">
      <SubmitButton icon="check">{t("stock.impact.confirm")}</SubmitButton>
      <a href={returnPath}>{t("common.cancel")}</a>
    </p>
  </>
);

export const stockImpactPage = (page: ImpactPage): string =>
  renderAdminPageSpec({
    form: { action: page.action, fields: reviewFields(page) },
    guide: "warehouse",
    route: page.route,
    session: page.session,
    title: t("stock.impact.heading"),
  });
