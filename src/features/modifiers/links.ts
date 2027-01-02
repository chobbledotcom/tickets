import { adminRedirect } from "#features/http/response.ts";
import { formPolicyAt } from "#features/http/route-gates.ts";
import type { TypedRouteHandler } from "#features/http/router.ts";
import { createAuthedHandler } from "#shared/forms/app.ts";
import type { FormParams } from "#shared/forms/data.ts";
import type { Modifier } from "#types";
import { childAddOnSaveError } from "./child-add-on-reachability.ts";
import {
  getModifier,
  modifierGroups,
  modifierListings,
  setModifierAnswers,
} from "./db.ts";

/** Selected ids from a checkbox group, positive integers only. A value that is
 *  not a plain whole number is dropped. */
const selectedIds = (form: FormParams, field: string): number[] =>
  form.getNumberArray(field);

/** Run a modifier-link save (scope or answer) for the loaded modifier, then
 * redirect back to its edit page with a flash. Shared by the scope and answer
 * link forms so the auth/load/redirect boilerplate lives once. An optional
 * `guard` runs before the write. A returned message blocks the save with that
 * error instead, for example the child-only add-on reachability check. */
const saveModifierLinks = (
  pattern: string,
  request: Request,
  id: number,
  save: (modifier: Modifier, form: FormParams) => Promise<unknown>,
  message: string,
  guard?: (modifier: Modifier, form: FormParams) => Promise<string | null>,
): Promise<Response> =>
  createAuthedHandler<{ id: number }, Modifier>({
    auth: formPolicyAt(pattern),
    handle: async ({ context: modifier, form }) => {
      const error = guard ? await guard(modifier, form) : null;
      if (error) return adminRedirect("modifierEdit", { id }, error, false);
      await save(modifier, form);
      return adminRedirect("modifierEdit", { id: modifier.id }, message, true);
    },
    loadContext: ({ id: modifierId }) => getModifier(modifierId),
  })(request, { id });

/** Write a scoped modifier's listing/group links from the submitted form. */
const writeScopeLinks = (
  modifier: Modifier,
  form: FormParams,
): Promise<unknown> => {
  if (modifier.scope === "listings") {
    return modifierListings.setIds(
      modifier.id,
      selectedIds(form, "listingIds"),
    );
  }
  if (modifier.scope === "groups") {
    return modifierGroups.setIds(modifier.id, selectedIds(form, "groupIds"));
  }
  return Promise.resolve();
};

/** Block a scope-links save that leaves an opt-in add-on reachable only
 * through a suppressed child (parents feature on), from the submitted links. */
const scopeLinksChildGuard = (
  modifier: Modifier,
  form: FormParams,
): Promise<string | null> =>
  childAddOnSaveError({
    active: modifier.active,
    groupIds: selectedIds(form, "groupIds"),
    listingIds: selectedIds(form, "listingIds"),
    name: modifier.name,
    scope: modifier.scope,
    trigger: modifier.trigger,
  });

export const handleScopeLinks: TypedRouteHandler<
  "POST /admin/modifiers/:id/links"
> = (request, { id }) =>
  saveModifierLinks(
    "/admin/modifiers/:id/links",
    request,
    id,
    writeScopeLinks,
    "Scope updated",
    scopeLinksChildGuard,
  );

export const handleAnswerLinks: TypedRouteHandler<
  "POST /admin/modifiers/:id/answers"
> = (request, { id }) =>
  saveModifierLinks(
    "/admin/modifiers/:id/answers",
    request,
    id,
    (modifier, form) =>
      setModifierAnswers(modifier.id, selectedIds(form, "answerIds")),
    "Answers updated",
  );
