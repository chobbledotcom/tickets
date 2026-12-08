// effects: pure
import { t } from "#i18n";
import {
  ADMIN_FEATURES,
  type AdminFeatureDefinition,
  type EnabledFeatures,
} from "#shared/admin-features.ts";
import { Flash } from "#shared/forms/flash.tsx";
import { isReadOnly } from "#shared/read-only-mode.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { settingsPage } from "#templates/admin/settings/page-shell.tsx";
import { SettingsCheckbox } from "#templates/admin/settings/settings-checkbox.tsx";
import { BackButton } from "#templates/components/actions.tsx";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import { ProseArticle } from "#templates/components/prose-article.tsx";
import { renderTable } from "#templates/components/table.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";

import type { AdminSession, Theme } from "#types";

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

export const adminFeaturePage = ({
  enabled,
  error,
  feature,
  inUse,
  session,
  success,
  theme,
}: {
  enabled: boolean;
  error?: string | undefined;
  feature: AdminFeatureDefinition;
  inUse: boolean;
  session: AdminSession;
  success?: string | undefined;
  theme: Theme;
}): string =>
  settingsPage(t(feature.labelKey), "settings")(session, theme)(
    <>
      <p>
        <BackButton href="/admin/settings">
          {t("features.back_to_settings")}
        </BackButton>
      </p>
      <div class="prose">
        <h1>{t(feature.labelKey)}</h1>
        <p>{t(feature.descriptionKey)}</p>
      </div>
      <Flash error={error} success={success} />
      {inUse || isReadOnly() ? (
        <div class="prose">
          <p>
            <strong>{t("features.status_label")}</strong>{" "}
            {t(
              enabled ? "features.status.enabled" : "features.status.disabled",
            )}
          </p>
          {inUse && (
            <>
              <p>{t("features.in_use")}</p>
              <p>{t("features.in_use_help")}</p>
            </>
          )}
        </div>
      ) : (
        <AdminSaveForm
          action={`/admin/features/${feature.slug}`}
          legend={t(feature.labelKey)}
          submitLabel={t("features.save")}
        >
          <SettingsCheckbox
            checked={enabled}
            label={t("features.enable_label")}
            labelClass="checkbox"
            name="enabled"
          />
        </AdminSaveForm>
      )}
    </>,
  );
