/**
 * Admin update page template — check for and apply updates
 */

import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import { GITHUB_RELEASES_URL } from "#shared/update.ts";
import { dataPageRenderer } from "#templates/admin/admin-page-spec.tsx";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import { ProseSection } from "#templates/components/prose-section.tsx";

export type UpdatePageState = {
  buildDate: string;
  buildCommit: string;
  latestVersion: string;
  latestVersionName: string;
  updateAvailable: boolean;
  providerConfigured: boolean;
};

/** Current build info section */
const CurrentVersion = ({ state }: { state: UpdatePageState }): JSX.Element => (
  <ProseSection title={t("update.current_version")}>
    <p>
      <strong>{t("update.built")}:</strong> {state.buildDate}
    </p>
    {state.buildCommit && (
      <p>
        <strong>{t("update.commit")}:</strong> <code>{state.buildCommit}</code>
      </p>
    )}
  </ProseSection>
);

/** Check for updates form */
const CheckForUpdates = (): JSX.Element => (
  <AdminSaveForm
    action="/admin/update/check"
    id="update-check"
    layout="inline"
    submitIcon="rotate-ccw"
    submitLabel={t("update.check_for_updates")}
  />
);

/** Update available section with deploy button */
const UpdateAvailable = ({
  state,
}: {
  state: UpdatePageState;
}): JSX.Element => (
  <ProseSection
    footer={
      state.providerConfigured ? (
        <AdminSaveForm
          action="/admin/update"
          class="no-bg"
          id="update-deploy"
          layout="inline"
          submitIcon="rotate-ccw"
          submitLabel={t("update.update_now")}
        />
      ) : (
        <p>
          <em>{t("update.cannot_update_automatically")}</em>
        </p>
      )
    }
    title={t("update.update_available")}
  >
    <p>
      <Raw
        html={t("update.new_version", {
          tag: state.latestVersion,
          version: state.latestVersionName,
        })}
      />
    </p>
  </ProseSection>
);

/** No update available section */
const UpToDate = ({
  latestVersion,
}: {
  latestVersion: string;
}): JSX.Element => (
  <ProseSection title={t("update.no_update_available")}>
    <p>{t("update.running_latest", { version: latestVersion })}</p>
  </ProseSection>
);

const renderBody = (state: UpdatePageState): JSX.Element => (
  <>
    <h2>{t("update.software_update")}</h2>

    <CurrentVersion state={state} />

    {state.updateAvailable ? (
      <UpdateAvailable state={state} />
    ) : state.latestVersion ? (
      <UpToDate latestVersion={state.latestVersion} />
    ) : null}

    <CheckForUpdates />

    <p>
      <a href={GITHUB_RELEASES_URL}>{t("update.release_notes_link")}</a>
    </p>
  </>
);

/** Admin update page. */
export const adminUpdatePage = dataPageRenderer(
  "update",
  "update.page_title",
  renderBody,
  true,
);
