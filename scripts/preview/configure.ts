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
  eachInOrder,
  mapped,
  type Pace,
  poll,
} from "#scripts/preview/steps.ts";
import { redactPath } from "#shared/redact-path.ts";
import {
  errorResult,
  okResult,
  type Result,
  tryResultAsync,
} from "#shared/result.ts";
import { isNotActivatedPage } from "#shared/update-page-markers.ts";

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
    /<div class="(?:error|success|info)"[^>]*role="alert"[^>]*>([\s\S]*?)<\/div>/i,
  );
  return notice?.[1] === undefined
    ? null
    : notice[1].replace(/<[^>]*>/g, "").trim();
};

/** The page that shows what a form did. A redirect names it, and it carries
 * the notice. An answer with no redirect is that page itself. */
const landingOf = (client: SiteClient, sent: Page): Promise<Page> =>
  sent.location === null ? Promise.resolve(sent) : client.get(sent.location);

const redirectPath = (location: string): string => {
  const [path] = location.split(/[?#]/, 1);
  return path && /^\/(?![\\/])/.test(path) ? redactPath(path) : "[redacted]";
};

const refusal = (what: string, sent: Page, notice: string | null): string =>
  `${what} The site answered ${sent.status}${
    sent.location === null ? "" : ` to ${redirectPath(sent.location)}`
  }${notice === null ? "." : `: ${notice}`}`;

/** A new preview can answer 400 before the setup page opens. */
const readStartupPage = async (
  client: SiteClient,
  path: string,
): Promise<Result<Page>> => {
  const read = await tryResultAsync(() => client.get(path));
  if (!read.ok)
    return errorResult(`GET ${path} failed. The site gave no answer.`);
  const page = read.value;
  const { status } = page;
  if (status === 400 || status === 404 || status >= 500) {
    return errorResult(refusal(`GET ${path} failed.`, page, null));
  }
  if (status === 200 && isNotActivatedPage(page.html)) {
    return errorResult(`GET ${path} answered 200. The site is not activated.`);
  }
  return okResult(page);
};

type StartupForm<Answer> = {
  path: string;
  action: string;
  fields: Fields;
  skipOnRedirect?: { location: string; value: Answer };
  check: (sent: Page) => Result<Answer>;
};

/** Only the GET can repeat. The POST uses the form and cookies from that GET. */
const submitWhenReady = async <Answer>(
  client: SiteClient,
  pace: Pace,
  form: StartupForm<Answer>,
): Promise<Result<Answer>> => {
  const { path, action, fields, skipOnRedirect } = form;
  const answer = await poll(
    pace,
    () => readStartupPage(client, path),
    (read) => read.ok,
  );
  if (!answer.ok) {
    const unit = pace.attempts === 1 ? "attempt" : "attempts";
    return errorResult(
      `${answer.error} The check stopped after ${pace.attempts} ${unit}.`,
    );
  }
  const page = answer.value;
  if (
    skipOnRedirect &&
    page.status === 302 &&
    page.location === skipOnRedirect.location
  ) {
    return okResult(skipOnRedirect.value);
  }
  if (page.status !== 200)
    return errorResult(refusal(`GET ${path} failed.`, page, null));
  const sent = client.submitHtmlOrNull(page.html, fields, action);
  if (sent === null) {
    return errorResult(
      `GET ${path} answered 200 without the form for ${action}.`,
    );
  }
  const response = await tryResultAsync(() => sent);
  return response.ok
    ? form.check(response.value)
    : errorResult(`POST ${action} failed. The site gave no answer.`);
};

const completeSetup: OwnerSiteStep<boolean> = (client, owner, pace) =>
  submitWhenReady(client, pace, {
    action: SETUP_PATH,
    check: (sent) =>
      sent.status === 302 && sent.location === "/setup/complete"
        ? okResult(true)
        : errorResult(refusal("Setup was refused.", sent, null)),
    fields: {
      acceptAgreement: "yes",
      adminPassword: owner.password,
      adminPasswordConfirm: owner.password,
      adminUsername: owner.username,
      country: COUNTRY,
    },
    path: SETUP_PATH,
    skipOnRedirect: { location: "/", value: false },
  });

export const loginWhenReady: OwnerSiteStep<null> = (client, owner, pace) =>
  submitWhenReady(client, pace, {
    action: "/admin/login",
    check: (sent) =>
      sent.status === 302 && sent.location?.split("?", 1)[0] === "/admin"
        ? okResult(null)
        : errorResult(refusal("The owner login was refused.", sent, null)),
    fields: owner,
    path: "/admin/",
  });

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
  if (!chosenPage.html.includes(`action="${SETTINGS_PATH}/${id}"`)) {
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
  return isConfigured(savedPage.html, id)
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
  andThen(completeSetup(client, plan.owner, pace), async (didSetup) => {
    if (!didSetup) {
      return okResult([
        "Setup was already complete, so the site was left as it is.",
      ]);
    }
    const login = await loginWhenReady(client, plan.owner, pace);
    if (!login.ok) {
      return errorResult(
        `Setup completed. No payment provider was configured. ${login.error}`,
      );
    }
    return mapped(
      await eachInOrder(plan.providers, (provider) =>
        configureProvider(client, provider),
      ),
      (lines) => ["Setup completed.", ...lines],
    );
  });
