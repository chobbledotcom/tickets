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
import { t } from "#i18n";
import { withCsrfForm } from "#routes/csrf.ts";
import { publicPageResponse, redirect } from "#routes/response.ts";
import { createRouter, defineRoutes } from "#routes/router.ts";
import { publicFormPage } from "#shared/app-forms.ts";
import { signCsrfToken } from "#shared/csrf.ts";
import { clearSavedFormData } from "#shared/forms/saved-data.ts";
import type { ResponseHandler } from "#shared/response-steps.ts";
import { getJoinForm } from "#templates/fields/admin.ts";
import { joinCompletePage, joinErrorPage, joinPage } from "#templates/join.tsx";
import type { User } from "#types";

/** The page an invite that names nobody usable answers with. */
const invalidInviteResponse = (status = 404): Promise<Response> =>
  publicPageResponse(() => joinErrorPage(t("error.invite_invalid")), status);

const withValidInvite = async (
  code: string,
  handler: ResponseHandler<[user: User]>,
): Promise<Response> => {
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

  return handler(user);
};

/** Route params for invite code routes */
type InviteCodeParams = { code: string };

const handleJoinGet = (request: Request, { code }: InviteCodeParams) =>
  withValidInvite(code, async (user) => {
    const username = await decryptUsername(user);
    return publicFormPage(request, (flash) =>
      joinPage(code, username, flash.error),
    );
  });

const setPassword = async (
  code: string,
  user: User,
  password: string,
): Promise<Response> => {
  const accepted = user.inviteWrappedDataKey
    ? await acceptInvite(user.id, user.inviteWrappedDataKey, code, password)
    : await activateKeylessUser(user.id, password);

  // Another request can consume the invite between the read and the update.
  if (!accepted) return invalidInviteResponse(409);
  return redirect("/join/complete", t("success.password_set"), true);
};

const handleJoinPost = (request: Request, { code }: InviteCodeParams) =>
  withCsrfForm(
    request,
    (error, status) =>
      publicPageResponse(() => joinPage(code, null, error), status),
    (form) => {
      clearSavedFormData();
      return withValidInvite(code, async (user) => {
        const result = getJoinForm().validate(form);
        if (result.valid)
          return setPassword(code, user, result.values.password);
        const username = await decryptUsername(user);
        await signCsrfToken();
        return publicPageResponse(
          () => joinPage(code, username, result.error),
          422,
        );
      });
    },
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
