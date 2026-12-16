import { requireValue } from "#shared/required-value.ts";
import type { App, Fields, Page } from "#test/blackbox/driver.ts";
import { followed, idFromRedirect } from "#test/blackbox/settings.ts";
import { pageRoot } from "#test-utils/test-browser/page.ts";
import { selectForm } from "#test-utils/test-browser/pressing.ts";

export const SERVICING_PATH = "/admin/servicing";
export const SERVICING_NEW_PATH = "/admin/servicing/new";
export const LEDGER_PATH = "/admin/ledger";

export const submitFormByButton = (
  app: App,
  page: Page,
  buttonText: string,
  fields: Fields,
): Promise<Page> => {
  const selected = selectForm(page, buttonText);
  return app.submitPage(
    { ...page, html: selected.form.outerHTML },
    selected.action,
    fields,
  );
};

export const createServiceEvent = async (app: App, fields: Fields) => {
  const sent = await app.submit(SERVICING_NEW_PATH, fields);
  return {
    id: idFromRedirect(sent, SERVICING_PATH),
    page: await followed(app, sent),
  };
};

export const recordCost = async (
  app: App,
  eventId: number,
  fields: Fields,
): Promise<Page> => {
  const page = await app.get(`${SERVICING_PATH}/${eventId}`);
  const result = await submitFormByButton(
    app,
    page,
    "Record service event cost",
    fields,
  );
  return result.status === 422 ? result : followed(app, result);
};

export const costEditAction = (page: Page, eventId: number): string => {
  const message = `No cost edit form found on service event ${eventId}`;
  const form = requireValue(
    pageRoot(page).querySelector(
      `form[action^="${SERVICING_PATH}/${eventId}/cost/"]`,
    ),
    message,
  );
  return requireValue(form.getAttribute("action"), message);
};
