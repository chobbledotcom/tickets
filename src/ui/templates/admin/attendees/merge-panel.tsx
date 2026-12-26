import { t } from "#i18n";
import { Flash } from "#shared/forms/flash.tsx";
import type {
  AttendeeMergeDecisionInput,
  AttendeeMergeDiff,
} from "#shared/merge/attendee-merge-types.ts";
import { pendingNotificationBadges } from "#templates/admin/attendee-notification-badges.tsx";
import { MergeDecisionTables } from "#templates/admin/attendees/merge-tables.tsx";
import { SubmitButton } from "#templates/components/actions.tsx";
import {
  AdminGetForm,
  AdminSaveForm,
} from "#templates/components/admin-form.tsx";
import type { Attendee } from "#types";

type MergeSourceInfo = {
  id: number;
  name: string;
  email: string;
  phone: string;
  address: string;
  special_instructions: string;
  ticket_token: string;
  email_owed?: number;
  email_pending?: number;
  webhooks_pending: number;
};

/** Search for and merge a source attendee into the current attendee. */
export const AttendeeMergePanel = (
  target: Attendee,
  source: MergeSourceInfo | null,
  searchToken: string | null,
  error?: string,
  mergeDiff?: AttendeeMergeDiff,
  choices?: AttendeeMergeDecisionInput,
): JSX.Element => (
  <article>
    <Flash error={error} />

    <h3>
      {t("admin.attendees.merge_attendee")}
      {/* The badges belong to the attendee the merge keeps, so the operator
          sees an owed send before they merge anything into it. */}
      {pendingNotificationBadges(target)}
    </h3>
    <h4>{t("admin.attendees.search_by_token")}</h4>
    <AdminGetForm
      action={`/admin/attendees/${target.id}/actions`}
      class="inline-row"
      layout="inline"
    >
      <label for="token">
        {t("admin.attendees.merge_token_label")}
        <input
          autofocus={!source}
          id="token"
          name="token"
          placeholder={t("attendee_form.enter_ticket_token_placeholder")}
          required
          type="text"
          value={searchToken || ""}
        />
      </label>
      <SubmitButton icon="search">
        {t("attendee_form.search_button")}
      </SubmitButton>
    </AdminGetForm>

    {source && mergeDiff && (
      <div>
        <div class="prose">
          <h3>
            {t("admin.attendees.merge_preview")}
            {/* The merge deletes the source attendee, so its owed sends show
                beside the preview the same way the target's do. */}
            {pendingNotificationBadges(source)}
          </h3>
          <p>{t("admin.attendees.merge_intro")}</p>
        </div>

        <AdminSaveForm
          action={`/admin/attendees/${target.id}/merge`}
          layout="sections"
          submitClass="danger"
          submitIcon="trash-2"
          submitLabel={t("admin.attendees.merge_submit")}
        >
          <input name="sourceToken" type="hidden" value={source.ticket_token} />
          <input name="mergeVersion" type="hidden" value={mergeDiff.version} />

          <MergeDecisionTables
            choices={choices}
            diff={mergeDiff}
            sourceName={source.name}
            targetName={target.name}
          />

          <p>
            <strong>{t("admin.attendees.merge_warning_label")}:</strong>{" "}
            {t("admin.attendees.merge_warning_text")}
          </p>
        </AdminSaveForm>
      </div>
    )}
  </article>
);
