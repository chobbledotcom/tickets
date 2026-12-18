/**
 * Admin domain settings routes - custom domain and host subdomain management
 */

import { logActivity } from "#db/activity-log.ts";
import { settings } from "#db/settings.ts";
import { t } from "#i18n";
import {
  type ErrorPageFn,
  runFormTask,
  settingsEndpointOk,
  settingsPost,
} from "#routes/admin/settings/helpers.ts";
import {
  checkSubdomainAvailable,
  registerBunnySubdomain,
  validateCustomDomain,
} from "#shared/bunny-cdn.ts";
import { isBunnyCdnEnabled, isBunnyDnsEnabled } from "#shared/config.ts";
import { DOMAIN_PATTERN } from "#shared/embed-hosts.ts";
import { existingPaymentProviderState } from "#shared/existing-payment-provider.ts";
import type { FormParams } from "#shared/form-data.ts";
import type { ResponseHandler } from "#shared/response-steps.ts";

const orErrorPage = <S extends { ok: true }, R>(
  result: S | { ok: false; error: string },
  errorPage: ErrorPageFn,
  onOk: (ok: S) => R | Promise<R>,
): ReturnType<ErrorPageFn> | R | Promise<R> =>
  result.ok ? onOk(result) : errorPage(result.error);

const requireSetting =
  (ready: () => boolean, errorKey: string) =>
  (errorPage: ErrorPageFn): ReturnType<ErrorPageFn> | null =>
    ready() ? null : errorPage(t(errorKey));

const domainPost = (
  endpoint: "customDomain" | "customDomainValidate" | "hostSubdomain",
) => {
  const requireService =
    endpoint === "hostSubdomain"
      ? requireSetting(
          isBunnyDnsEnabled,
          "settings.subdomain.flash.not_configured",
        )
      : requireSetting(isBunnyCdnEnabled, "error.bunny_cdn_not_configured");
  return (save: ResponseHandler<[form: FormParams, errorPage: ErrorPageFn]>) =>
    settingsPost({ endpoint })(
      (form, errorPage) => requireService(errorPage) ?? save(form, errorPage),
    );
};

const requireRecovery = requireSetting(
  () => existingPaymentProviderState().recoveryChoices.length === 0,
  "error.payment_provider_recovery_required",
);
/** Run a domain command while no other settings task is active. Every domain
 * command waits for the owner to settle existing payments first, because any
 * of them can move the domain the payment webhook points at. */
const runGuardedTask = (
  taskName: string,
  errorPage: ErrorPageFn,
  form: FormParams,
  task: () => Promise<Response>,
): Promise<Response> =>
  runFormTask(taskName, form, errorPage, () =>
    Promise.resolve(requireRecovery(errorPage) ?? task()),
  );

/** Run one Bunny API call as a domain task. Hold the task lock, wait for any
 * payment-provider recovery, then report the call's failure on this form. */
const runBunnyDomainTask = <T extends { ok: true }>(
  taskName: string,
  errorPage: ErrorPageFn,
  form: FormParams,
  call: () => Promise<T | { ok: false; error: string }>,
  onOk: (value: T) => Promise<Response>,
): Promise<Response> =>
  runGuardedTask(taskName, errorPage, form, async () =>
    orErrorPage(await call(), errorPage, onOk),
  );

/** Handle POST /admin/settings/custom-domain - save custom domain */
export const handleCustomDomainPost = domainPost("customDomain")(
  (form, errorPage) => {
    const raw = form.getString("customDomain").toLowerCase();

    if (raw !== "" && !DOMAIN_PATTERN.test(raw)) {
      return errorPage(t("error.invalid_domain_format"));
    }

    return runGuardedTask("custom-domain", errorPage, form, async () => {
      if (raw === "") {
        await settings.update.customDomain("");
        await logActivity("Custom domain cleared");
        return settingsEndpointOk(
          "customDomain",
          t("success.custom_domain_cleared"),
        );
      }
      await settings.update.customDomain(raw);
      await logActivity(`Custom domain set to ${raw}`);

      // Attempt validation immediately after saving
      const result = await validateCustomDomain(raw);
      if (result.ok) {
        await settings.update.customDomainLastValidated();
        await logActivity(`Custom domain validated: ${raw}`);
        return settingsEndpointOk(
          "customDomain",
          t("success.custom_domain_saved_validated"),
        );
      }

      return errorPage(
        t("settings.advanced.custom_domain_saved_unvalidated", {
          error: result.error,
        }),
      );
    });
  },
);

/** Handle POST /admin/settings/custom-domain/validate - validate with Bunny CDN */
export const handleCustomDomainValidatePost = domainPost(
  "customDomainValidate",
)((form, errorPage) => {
  const customDomain = settings.customDomain;
  if (!customDomain) {
    return errorPage(t("error.no_custom_domain"));
  }

  return runBunnyDomainTask(
    "custom-domain-validate",
    errorPage,
    form,
    () => validateCustomDomain(customDomain),
    async () => {
      await settings.update.customDomainLastValidated();
      await logActivity(`Custom domain validated: ${customDomain}`);
      return settingsEndpointOk(
        "customDomainValidate",
        t("success.custom_domain_validated"),
      );
    },
  );
});

/** Valid subdomain: lowercase letters, digits, hyphens, no edge hyphen. */
const SUBDOMAIN_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** Handle POST /admin/settings/host-subdomain - preview or register subdomain */
export const handleHostSubdomainPost = domainPost("hostSubdomain")(
  async (form, errorPage) => {
    if (settings.bunnySubdomain) {
      return errorPage(t("settings.subdomain.flash.already_set"));
    }

    const raw = form.getString("subdomain").toLowerCase().trim();
    if (!raw || !SUBDOMAIN_PATTERN.test(raw)) {
      return errorPage(t("settings.subdomain.flash.invalid"));
    }

    const save = form.getString("save");

    if (!save) {
      // Preview: check availability only
      const check = await checkSubdomainAvailable(raw);
      if (!check.ok) {
        return errorPage(check.error);
      }
      if (!check.available) {
        return errorPage(t("settings.subdomain.flash.taken", { name: raw }));
      }
      return settingsEndpointOk(
        "hostSubdomain",
        t("settings.subdomain.flash.available", { domain: check.fullDomain }),
        `${raw}\n${check.fullDomain}`,
      );
    }

    return runBunnyDomainTask(
      "host-subdomain",
      errorPage,
      form,
      () => registerBunnySubdomain(raw),
      async (ok_) => {
        await settings.update.bunnySubdomain(ok_.fullDomain);
        await logActivity(`Host subdomain set to ${ok_.fullDomain}`);
        return settingsEndpointOk(
          "hostSubdomain",
          t("settings.subdomain.flash.registered", {
            domain: ok_.fullDomain,
          }),
        );
      },
    );
  },
);
