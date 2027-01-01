// effects: pure
import type { WarehouseBlockingOrders } from "#db/stock/reservation-orders.ts";
import { reservationCustomerColumn } from "#features/stock/booking-link.ts";
import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import {
  ADMIN_FEATURES,
  type AdminFeatureDefinition,
  type EnabledFeatures,
} from "#shared/admin/features.ts";
import { currentAdminSurface } from "#shared/admin-surface/context.ts";
import { adminPath } from "#shared/admin-surface/index.ts";
import { renderField } from "#shared/forms/rendering.tsx";
import type { TableColumn } from "#shared/tables/column.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import { ProseArticle } from "#templates/components/prose-article.tsx";
import { renderTable } from "#templates/components/table.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";

type FeatureRow = {
  enabled: boolean;
  feature: AdminFeatureDefinition;
};

const featureRows = (enabledFeatures: EnabledFeatures): FeatureRow[] =>
  ADMIN_FEATURES.map((feature) => ({
    enabled: enabledFeatures[feature.key],
    feature,
  }));

const featureColumns: TableColumn<FeatureRow>[] = [
  translatedTableColumn("features.column.feature", ({ feature }) => (
    <a href={`/admin/features/${feature.slug}`}>{t(feature.labelKey)}</a>
  )),
  translatedTableColumn("features.column.status", ({ enabled }) =>
    t(enabled ? "features.status.enabled" : "features.status.disabled"),
  ),
];

const featureTable = defineTable(featureColumns);

/** The settings-page feature summary. It is deliberately not an editor: each
 * linked detail page explains one feature before offering its switch. */
export const FeaturesTable = ({
  enabledFeatures,
}: {
  enabledFeatures: EnabledFeatures;
}): JSX.Element => (
  <ProseArticle
    heading={<h2 id="settings-features">{t("features.title")}</h2>}
    prose={<p>{t("features.intro")}</p>}
  >
    {renderTable(featureTable, featureRows(enabledFeatures))}
  </ProseArticle>
);

export const featureInUseHelp = (feature: AdminFeatureDefinition): string =>
  t(
    feature.key === "warehouse"
      ? "features.warehouse.in_use_help"
      : "features.in_use_help",
  );

const orderTable = defineTable<WarehouseBlockingOrders["orders"][number]>([
  reservationCustomerColumn,
  translatedTableColumn("terms.ticket", ({ attendeeId }) => (
    <a href={adminPath("attendeeStock", { attendeeId })}>#{attendeeId}</a>
  )),
]);

const WarehouseUsage = ({
  holdCount,
  orders,
  total,
}: WarehouseBlockingOrders) => (
  <>
    <p>{t("features.warehouse.holds", { count: holdCount })}</p>
    <p>{t("features.warehouse.orders", { count: total })}</p>
    {orders.length > 0 && renderTable(orderTable, orders)}
    {orders.length < total && (
      <p>{t("features.warehouse.more", { count: total - orders.length })}</p>
    )}
  </>
);

type FeatureDetailProps = {
  enabled: boolean;
  feature: AdminFeatureDefinition;
  inUse: boolean;
  warehouse?: WarehouseBlockingOrders | null | undefined;
};

const FeatureDetailBody = ({
  enabled,
  feature,
  inUse,
  warehouse,
}: FeatureDetailProps): JSX.Element => (
  <>
    <div class="prose">
      <h1>{t(feature.labelKey)}</h1>
      <p>{t(feature.descriptionKey)}</p>
    </div>
    {inUse || currentAdminSurface().mode !== "normal" ? (
      <div class="prose">
        <p>
          <strong>{t("features.status_label")}</strong>{" "}
          {t(enabled ? "features.status.enabled" : "features.status.disabled")}
        </p>
        {inUse && (
          <>
            <p>{t("features.in_use")}</p>
            <p>{featureInUseHelp(feature)}</p>
            {warehouse && <WarehouseUsage {...warehouse} />}
          </>
        )}
      </div>
    ) : (
      <AdminSaveForm
        action={`/admin/features/${feature.slug}`}
        legend={t(feature.labelKey)}
        submitLabel={t("features.save")}
      >
        <Raw
          html={renderField(
            {
              label: t("features.enable_label"),
              labelClass: "checkbox",
              name: "enabled",
              type: "checkbox",
            },
            enabled ? "true" : undefined,
          )}
        />
      </AdminSaveForm>
    )}
  </>
);

export const adminFeaturePage = (props: FeatureDetailProps): string =>
  renderAdminPageSpec({
    body: () => <FeatureDetailBody {...props} />,
    guide: true,
    route: "settingsFeatures",
    title: t(props.feature.labelKey),
  });
