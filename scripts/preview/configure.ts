/**
 * Set up a new preview through its own pages, as the owner would: complete
 * `/setup` with the shared login, sign in, and save the sandbox keys of each
 * payment provider. The providers are saved once, in the run that completes
 * setup. The app refuses to switch back to a provider that already holds
 * keys, so a second pass could not continue a half-made setup. A site that
 * is already set up is left as it is.
 */

import type { Fields, Page, SiteClient } from "#scripts/preview/site-client.ts";
import {
  andThen,
  catchResult,
  eachInOrder,
  mapped,
  type Pace,
  poll,
} from "#scripts/preview/steps.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";

export type Owner = { password: string; username: string };

/** A site step that signs in with the owner login and polls at `pace`. */
export type OwnerSiteStep<Answer> = (
  client: SiteClient,
  owner: Owner,
  pace: Pace,
) => Promise<Result<Answer>>;

/** One payment provider: its id on the settings page and the fields that its
 * credentials form takes. */
export type ProviderPlan = { fields: Fields; id: string };

export type SitePlan = { owner: Owner; providers: readonly ProviderPlan[] };

const SETUP_PATH = "/setup/";
const SETTINGS_PAGE = "/admin/settings/payment";
const SETTINGS_PATH = "/admin/settings";
const COUNTRY = "GB";

/** The text of the first notice that a page shows, or null when it shows
 * none. A refused form leaves its reason in such a notice. */
const noticeTextOrNull = (html: string): string | null => {
  const notice = html.match(
    /<div\b[^>]*\bclass="(?:error|success|info)"[^>]*role="alert"[^>]*>([\s\S]*?)<\/div>/i,
  );
  return notice?.[1] === undefined
    ? null
    : notice[1].replace(/<[^>]*>/g, "").trim();
};

/** The page that shows what a form did. A redirect names it, and it carries
 * the notice. An answer with no redirect is that page itself. */
const landingOf = (client: SiteClient, sent: Page): Promise<Page> =>
  sent.status === 303 && sent.location !== null
    ? client.get(sent.location)
    : Promise.resolve(sent);

const refusal = (what: string, sent: Page, notice: string | null): string =>
  `${what} The site answered ${sent.status}${
    sent.location === null ? "" : ` to ${sent.location}`
  }${notice === null ? "." : `: ${notice}`}`;

/** One readiness check against `/setup/`. A 404, 5xx, or network error means
 * the preview is still starting. */
const probeSetup = (client: SiteClient): Promise<Result<Page>> =>
  catchResult(
    client
      .get(SETUP_PATH)
      .then((page) =>
        page.status !== 404 && page.status < 500
          ? okResult(page)
          : errorResult(`status ${page.status}`),
      ),
  );

/** Ask for the setup page until the site answers it. A new site needs a
 * moment to start, and a new hostname can fail to resolve for a short time. */
const waitForSite = async (
  client: SiteClient,
  pace: Pace,
): Promise<Result<Page>> => {
  const answer = await poll(
    pace,
    () => probeSetup(client),
    (result) => result.ok,
  );
  return answer.ok
    ? answer
    : errorResult(
        `The site gave no answer after ${pace.attempts} tries (${answer.error}).`,
      );
};

/** Complete `/setup` when the site still offers it. The answer says whether
 * this run did it. */
const completeSetup = async (
  client: SiteClient,
  owner: Owner,
  setupPage: Page,
): Promise<Result<boolean>> => {
  if (setupPage.status === 302) return okResult(false);
  if (setupPage.status !== 200) {
    return errorResult(
      refusal("The setup page did not open.", setupPage, null),
    );
  }
  const sent = await client.submitHtml(
    setupPage.html,
    {
      acceptAgreement: "yes",
      adminPassword: owner.password,
      adminPasswordConfirm: owner.password,
      adminUsername: owner.username,
      country: COUNTRY,
    },
    SETUP_PATH,
  );
  return sent.status === 303 && sent.location === "/setup/complete"
    ? okResult(true)
    : errorResult(refusal("Setup was refused.", sent, null));
};

/** Sign in as the owner. A refused login goes back to the login page. */
const logIn = async (
  client: SiteClient,
  owner: Owner,
): Promise<Result<null>> => {
  const sent = await client.submit(
    "/admin/",
    { password: owner.password, username: owner.username },
    "/admin/login",
  );
  const address = sent.location ?? "";
  const accepted = sent.status === 303 && /^\/admin(?:\?|$)/.test(address);
  return accepted
    ? okResult(null)
    : errorResult(refusal("The owner login was refused.", sent, null));
};

/** Wait for the site to answer, then sign in as its owner. */
export const loginWhenReady: OwnerSiteStep<null> = (client, owner, pace) =>
  andThen(waitForSite(client, pace), () => logIn(client, owner));

/** A provider shows its test button once its key is saved. */
const isConfigured = (html: string, id: string): boolean =>
  html.includes(`id="${id}-test-btn"`);

/** Choose the provider, so that its credentials form shows, then save it. */
const configureProvider = async (
  client: SiteClient,
  provider: ProviderPlan,
): Promise<Result<string>> => {
  const { id } = provider;
  const chosen = await client.submit(
    SETTINGS_PAGE,
    { paymentProvider: id },
    `${SETTINGS_PATH}/payment-provider`,
  );
  const chosenPage = await landingOf(client, chosen);
  if (
    chosen.status !== 303 ||
    !chosenPage.html.includes(`action="${SETTINGS_PATH}/${id}"`)
  ) {
    return errorResult(
      refusal(
        `Choosing ${id} was refused.`,
        chosen,
        noticeTextOrNull(chosenPage.html),
      ),
    );
  }
  const saved = await client.submitHtml(
    chosenPage.html,
    provider.fields,
    `${SETTINGS_PATH}/${id}`,
  );
  const savedPage = await landingOf(client, saved);
  return saved.status === 303 && isConfigured(savedPage.html, id)
    ? okResult(`${id} configured.`)
    : errorResult(
        refusal(
          `Saving ${id} was refused.`,
          saved,
          noticeTextOrNull(savedPage.html),
        ),
      );
};

/** The lines that describe what this run did. */
export const configureSite = (
  client: SiteClient,
  plan: SitePlan,
  pace: Pace,
): Promise<Result<string[]>> =>
  andThen(
    andThen(waitForSite(client, pace), (setupPage) =>
      completeSetup(client, plan.owner, setupPage),
    ),
    (didSetup) =>
      didSetup
        ? andThen(logIn(client, plan.owner), async () =>
            mapped(
              await eachInOrder(plan.providers, (provider) =>
                configureProvider(client, provider),
              ),
              (lines) => ["Setup completed.", ...lines],
            ),
          )
        : Promise.resolve(
            okResult([
              "Setup was already complete, so the site was left as it is.",
            ]),
          ),
  );
