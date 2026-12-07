import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import type { TypedRouteHandler } from "#routes/router.ts";

/**
 * Admin seed data routes. The page builds example listings, groups, and
 * reviews.
 */

import { settingsRead } from "#db/settings/read.ts";
import { t } from "#i18n";
import { gatedPost } from "#routes/auth.ts";
import { adminRedirect, htmlResponse } from "#routes/response.ts";
import { authPageAt, formPolicyAt } from "#routes/route-gates.ts";
import type { FormParams } from "#shared/form-data.ts";
import {
  checkSeedDraft,
  type SeedBlueprint,
  type SeedProblem,
} from "#shared/seeds/blueprint.ts";
import { createSeedBlueprint, type SeedResult } from "#shared/seeds/create.ts";
import {
  ADD_COMMANDS,
  applyDraftCommand,
  type DraftCommand,
  draftRevision,
  REMOVE_COMMANDS,
  readSeedDraft,
  type SeedDraft,
} from "#shared/seeds/draft.ts";
import { exampleSeedDraft } from "#shared/seeds/example.ts";
import { previewOf } from "#shared/seeds/preview.ts";
import { todayInTz } from "#shared/timezone.ts";
import { adminSeedsPage } from "#templates/admin/seeds.tsx";
import type { AdminSession } from "#types";

/** The date that a new review row starts on. */
const today = (): string => todayInTz(settingsRead.timezone);

/** The command a remove button carried, if any. */
const removeCommandOf = (form: FormParams) =>
  Object.values(REMOVE_COMMANDS).find((command) => form.has(command));

/** The commands that a button posts under the name "command". An unknown
 *  value previews, because a preview writes nothing. */
const NAMED_COMMANDS: readonly DraftCommand[] = [
  ...Object.values(ADD_COMMANDS),
  "create",
];

const commandOf = (form: FormParams): DraftCommand =>
  removeCommandOf(form) ??
  NAMED_COMMANDS.find((command) => command === form.getString("command")) ??
  "preview";

const commandValue = (form: FormParams): string => {
  const remove = removeCommandOf(form);
  return remove === undefined ? "" : form.getString(remove);
};

const problemsPage = (
  session: AdminSession,
  draft: SeedDraft,
  problems: readonly SeedProblem[],
) => htmlResponse(adminSeedsPage(session, { draft, problems }));

const previewState = (draft: SeedDraft, blueprint: SeedBlueprint) => ({
  draft,
  preview: previewOf(blueprint),
  problems: [],
  revision: draftRevision(draft),
});

const previewPage = (session: AdminSession, draft: SeedDraft) => {
  const check = checkSeedDraft(draft);
  return check.ok
    ? htmlResponse(
        adminSeedsPage(session, previewState(draft, check.blueprint)),
      )
    : problemsPage(session, draft, check.problems);
};

const resultCounts = (result: SeedResult) => ({
  attendees: result.attendeesCreated,
  groups: result.groupsCreated,
  listings: result.listingsCreated,
  reviews: result.reviewsCreated,
});

/** Handle GET /admin/seeds (show the example draft) */
const handleSeedsGet: TypedRouteHandler<"GET /admin/seeds"> = authPageAt(
  "/admin/seeds",
)((session, _request, flash) =>
  adminSeedsPage(session, {
    draft: exampleSeedDraft(today()),
    error: flash.error,
    info: flash.info,
    problems: [],
  }),
);

const handleSeedsPost: TypedRouteHandler<"POST /admin/seeds"> = gatedPost(
  formPolicyAt("/admin/seeds"),
)(async (session, form) => {
  const draft = readSeedDraft(form);
  const command = commandOf(form);

  if (command !== "create" && command !== "preview") {
    return htmlResponse(
      adminSeedsPage(session, {
        draft: applyDraftCommand(draft, command, commandValue(form), today()),
        problems: [],
      }),
    );
  }

  if (command === "preview") return previewPage(session, draft);

  const check = checkSeedDraft(draft);
  if (!check.ok) return problemsPage(session, draft, check.problems);
  if (form.getString("previewed") !== draftRevision(draft)) {
    return htmlResponse(
      adminSeedsPage(session, {
        ...previewState(draft, check.blueprint),
        info: t("admin.seeds.preview_stale"),
      }),
    );
  }
  const created = await createSeedBlueprint(check.blueprint);
  if (!created.ok) {
    return htmlResponse(
      adminSeedsPage(session, {
        draft,
        error: t("admin.seeds.created_partial", {
          ...resultCounts(created.result),
          reason: created.error,
        }),
        problems: [],
      }),
    );
  }
  return adminRedirect(
    "seeds",
    {},
    t("admin.seeds.created", resultCounts(created.result)),
    true,
  );
});

/** Seeds routes */
export const adminHandlers = defineAdminRoutes({
  "GET /admin/seeds": handleSeedsGet,
  "POST /admin/seeds": handleSeedsPost,
});
