/**
 * Join routes - public invite acceptance flow
 */

import { acceptInvite, activateKeylessUser } from "#db/user-activation.ts";
import {
  decryptAdminLevel,
  decryptUsername,
  getUserByInviteCode,
  isInviteValid,
} from "#db/users.ts";
import {
  errorRedirect,
  publicPageResponse,
  redirect,
} from "#features/http/response.ts";
import { createRouter, defineRoutes } from "#features/http/router.ts";
import { t } from "#i18n";
import { createFormRoute, publicFormPage } from "#shared/app-forms.ts";
import type { ResponseHandler } from "#shared/response-steps.ts";
import { getJoinForm } from "#templates/fields/admin.ts";
import type { User } from "#types";
import { joinCompletePage, joinErrorPage, joinPage } from "./templates.tsx";

/** The page an invite that names nobody usable answers with. */
const invalidInviteResponse = (): Promise<Response> =>
  publicPageResponse(() => joinErrorPage(t("error.invite_invalid")), 404);

/** Validate invite code and return user, or an error response */
const validateInvite = async (
  code: string,
): Promise<{ user: User; username: string } | Response> => {
  const user = await getUserByInviteCode(code);
  if (!user) {
    return invalidInviteResponse();
  }

  const valid = await isInviteValid(user);
  if (!valid) {
    return publicPageResponse(
      () => joinErrorPage(t("error.invite_expired")),
      410,
    );
  }

  // Editors hold no DATA_KEY, so their invite carries no handoff and they
  // activate keyless. Every other role self-activates by unwrapping the
  // DATA_KEY handoff under this invite code. An invite missing that handoff
  // (for example, one created before self-activation existed) cannot complete.
  // The owner re-invites instead, and those invites expire within a week.
  const adminLevel = await decryptAdminLevel(user);
  if (adminLevel !== "editor" && !user.inviteWrappedDataKey) {
    return invalidInviteResponse();
  }

  return { user, username: await decryptUsername(user) };
};

type InviteHandler = ResponseHandler<
  [code: string, user: User, username: string]
>;

type RequestInviteHandler = ResponseHandler<
  [request: Request, ...invite: Parameters<InviteHandler>]
>;

/** Run handler with validated invite, returning error response if invalid */
const withValidInvite = async (
  code: string,
  handler: InviteHandler,
): Promise<Response> => {
  const result = await validateInvite(code);
  return result instanceof Response
    ? result
    : handler(code, result.user, result.username);
};

/** Route params for invite code routes */
type InviteCodeParams = { code: string };

/** Build a join handler that checks the invite code before its callback. */
const joinRoute =
  (handler: RequestInviteHandler) =>
  (request: Request, { code }: InviteCodeParams): Promise<Response> =>
    withValidInvite(code, (code, user, username) =>
      handler(request, code, user, username),
    );

/**
 * Handle GET /join/:code
 */
const handleJoinGet = joinRoute((request, code, _user, username) =>
  publicFormPage(request, (flash) =>
    joinPage(code, username, getJoinForm().render(), flash.error),
  ),
);

const setPasswordRoute = (code: string, user: User) =>
  createFormRoute({
    form: getJoinForm(),
    onInvalid: ({ error }) => errorRedirect(`/join/${code}`, error),
    onValid: async ({ values }) => {
      // Editors activate keyless with no DATA_KEY to unwrap. Every other role
      // unwraps the handoff with this invite code and re-wraps it under the new
      // password's KEK. validateInvite already guarantees a handoff for
      // non-editors.
      const accepted = user.inviteWrappedDataKey
        ? await acceptInvite(
            user.id,
            user.inviteWrappedDataKey,
            code,
            values.password,
          )
        : await activateKeylessUser(user.id, values.password);
      // The accept is a guarded single-use UPDATE. If a concurrent or replayed
      // submit already consumed this invite, no row changes. Do not tell the
      // user their password was set, because the account is bound to the first
      // submit's password, not this one.
      if (!accepted) {
        return errorRedirect(`/join/${code}`, t("error.invite_invalid"));
      }
      return redirect("/join/complete", t("success.password_set"), true);
    },
  });

/**
 * Handle POST /join/:code
 */
const handleJoinPost = joinRoute((request, code, user) =>
  setPasswordRoute(code, user)(request, {}),
);

/**
 * Handle GET /join/complete - password set confirmation page
 */
const handleJoinComplete = (): Promise<Response> =>
  publicPageResponse(joinCompletePage);

/** Join routes */
const joinRoutes = defineRoutes({
  "GET /join/:code": handleJoinGet,
  "GET /join/complete": handleJoinComplete,
  "POST /join/:code": handleJoinPost,
});

export const routeJoin = createRouter(joinRoutes);
