/**
 * POST handler factory for a group's own form routes: CSRF, auth, and the
 * group row loaded from the table, handed to the handler together. The gate
 * comes from the route the handler serves, so the audience is written once,
 * in the admin surface.
 */

import { getGroupById } from "#db/groups.ts";
import { formPolicyAt } from "#features/http/route-gates.ts";
import type { TypedRouteHandler } from "#features/http/router.ts";
import { createAuthedHandler } from "#shared/forms/app.ts";
import type { FormParams } from "#shared/forms/data.ts";
import type { ResponseHandler } from "#shared/response/steps.ts";
import type { Group } from "#types";

export const loadGroupContext = ({ id }: { id: number }) => getGroupById(id);

export const groupFormPost = (
  pattern: string,
  handler: ResponseHandler<[group: Group, form: FormParams]>,
): TypedRouteHandler<"POST /admin/groups/:id"> =>
  createAuthedHandler<{ id: number }, Group>({
    auth: formPolicyAt(pattern),
    handle: ({ context, form }) => handler(context, form),
    loadContext: loadGroupContext,
  });
