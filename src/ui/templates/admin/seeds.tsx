/**
 * Example-data page. The owner edits listing rows, previews them, then creates
 * them. The page uses plain form posts and no client JavaScript.
 */

import { t } from "#i18n";
import type { Child } from "#jsx/jsx-runtime.ts";
import { CsrfForm } from "#shared/forms/csrf-form.tsx";
import type { SeedProblem } from "#shared/seeds/blueprint.ts";
import type { SeedDraft } from "#shared/seeds/draft.ts";
import { MAX_SEED_LISTINGS } from "#shared/seeds/limits.ts";
import type { SeedPreview } from "#shared/seeds/preview.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { BackButton, SubmitButton } from "#templates/components/actions.tsx";
import { ProseHeading } from "#templates/components/prose-heading.tsx";
import type { AdminSession } from "#types";
import { type ProblemMap, problemMap } from "./seeds/fields.tsx";
import { SeedsPreview } from "./seeds/preview.tsx";
import { DraftRows } from "./seeds/rows.tsx";

export type SeedsPageState = {
  draft: SeedDraft;
  error?: string | undefined;
  info?: string | undefined;
  preview?: SeedPreview | undefined;
  problems: readonly SeedProblem[];
  revision?: string | undefined;
};

const addButton = (
  command: string,
  disabled: boolean,
  label: string,
): JSX.Element => (
  <p class="form-actions">
    <SubmitButton
      class="secondary"
      disabled={disabled}
      formNoValidate
      icon="plus"
      name="command"
      value={command}
    >
      {label}
    </SubmitButton>
  </p>
);

const limitHint = (count: number, max: number): JSX.Element | null =>
  count >= max ? (
    <p class="small">{t("admin.seeds.limit_reached", { max })}</p>
  ) : null;

type SectionSpec = {
  addCommand: string;
  addLabelKey: string;
  emptyKey: string;
  introKey: string;
  max: number;
  titleKey: string;
};

/** One model section: its rows, its empty note, and its add button. */
const DraftSection = ({
  children,
  count,
  section,
}: {
  children?: Child;
  count: number;
  section: SectionSpec;
}): JSX.Element => (
  <fieldset>
    <legend>{t(section.titleKey)}</legend>
    <p>{t(section.introKey)}</p>
    {children}
    {count === 0 && <p>{t(section.emptyKey)}</p>}
    {limitHint(count, section.max)}
    {addButton(
      section.addCommand,
      count >= section.max,
      t(section.addLabelKey),
    )}
  </fieldset>
);

/* jscpd:ignore-start -- static section data, not code */
const DRAFT_SECTIONS: readonly SectionSpec[] = [
  {
    addCommand: "addListing",
    addLabelKey: "admin.seeds.listings.add",
    emptyKey: "admin.seeds.listings.empty",
    introKey: "admin.seeds.listings.intro",
    max: MAX_SEED_LISTINGS,
    titleKey: "admin.seeds.listings.heading",
  },
];
/* jscpd:ignore-end */

const DraftSections = ({
  draft,
  problems,
}: {
  draft: SeedDraft;
  problems: ProblemMap;
}): JSX.Element => (
  <>
    {DRAFT_SECTIONS.map((section) => (
      <DraftSection count={draft.listings.length} section={section}>
        <DraftRows all={draft} problems={problems} />
      </DraftSection>
    ))}
  </>
);

/** The one page renderer. The route passes the draft and the optional preview
 *  it made from that draft. */
export const adminSeedsPage = (
  session: AdminSession,
  state: SeedsPageState,
): string => {
  const problems = problemMap(state.problems);
  return renderAdminPageSpec({
    body: (
      <>
        <CsrfForm action="/admin/seeds">
          {/* Enter chooses the first submit button. Preview is the safe
              default. The add and remove buttons carry formnovalidate while a
              row is incomplete. */}
          <button
            class="visually-hidden"
            hidden
            name="command"
            tabindex={-1}
            type="submit"
            value="preview"
          >
            {t("admin.seeds.preview_button")}
          </button>
          <ProseHeading heading={t("admin.seeds.heading")}>
            <p>{t("admin.seeds.intro")}</p>
          </ProseHeading>

          <DraftSections draft={state.draft} problems={problems} />

          <p class="form-actions">
            <SubmitButton icon="search" name="command" value="preview">
              {t("admin.seeds.preview_button")}
            </SubmitButton>
          </p>

          {state.preview !== undefined && state.revision !== undefined && (
            <SeedsPreview preview={state.preview} revision={state.revision} />
          )}
        </CsrfForm>
        <p>
          <BackButton href="/admin">{t("admin.seeds.back")}</BackButton>
        </p>
      </>
    ),
    flash: {
      error: state.error,
      info: state.info,
    },
    route: "seeds",
    session,
    title: t("admin.seeds.title"),
  });
};
