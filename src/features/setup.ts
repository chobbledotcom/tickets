/**
 * Setup routes - initial system configuration
 */

import { logActivity } from "#db/activity-log.ts";
import { SetupAlreadyCompleteError, settings } from "#db/settings.ts";
import { t } from "#i18n";
import { applyFlash, requireCsrfForm } from "#routes/csrf.ts";
import { htmlResponse, redirectResponse } from "#routes/response.ts";
import { createRouter, defineRoutes } from "#routes/router.ts";
import { DEFAULT_COUNTRY, isValidCountry } from "#shared/countries.ts";
import { csrfInvalidFormMessage, signCsrfToken } from "#shared/csrf.ts";
import type { FormParams } from "#shared/form-data.ts";
import { clearSavedFormData } from "#shared/forms/saved-data.ts";
import { ErrorCode, logDbError, logDebug, logError } from "#shared/logger.ts";
import { getSetupForm } from "#templates/fields/admin.ts";
import {
  setupCompletePage,
  setupConflictPage,
  setupPage,
} from "#templates/setup.tsx";

/**
 * Validate setup form data (uses form framework + custom validation)
 */
type SetupValidation =
  | {
      valid: true;
      username: string;
      password: string;
      country: string;
    }
  | { valid: false; error: string };

const validateSetupForm = (
  form: FormParams,
  country: string,
): SetupValidation => {
  logDebug("Setup", "Validating form data...");
  logDebug("Setup", `Form keys: ${Array.from(form.keys()).join(", ")}`);

  const validation = getSetupForm().validate(form);
  if (!validation.valid) {
    logDebug("Setup", `Form framework validation failed: ${validation.error}`);
    return validation;
  }

  const { adminUsername: username, adminPassword: password } =
    validation.values;

  // Check Data Controller Agreement acceptance
  const acceptAgreement = form.get("acceptAgreement");
  if (acceptAgreement !== "yes") {
    logDebug("Setup", "Agreement not accepted");
    return {
      error: t("error.agreement_required"),
      valid: false,
    };
  }

  if (!isValidCountry(country)) {
    logDebug("Setup", `Invalid country code: ${country}`);
    return { error: t("error.country_invalid"), valid: false };
  }

  logDebug("Setup", "Validation passed");
  return {
    country,
    password,
    username,
    valid: true,
  };
};

/** Setup completion check callback type */
type SetupCheck = () => Promise<boolean>;

/** A setup route handler: the request plus the completion check it guards on. */
type SetupHandler = (
  request: Request,
  isSetupComplete: SetupCheck,
) => Promise<Response>;

/**
 * Handle GET /setup/
 */
const handleSetupGet: SetupHandler = async (request, isSetupComplete) => {
  if (await isSetupComplete()) return redirectResponse("/");
  await signCsrfToken();
  const flash = applyFlash(request);
  return htmlResponse(setupPage(flash.error));
};

/**
 * Handle POST /setup/
 * Validates CSRF token using signed token pattern
 */
const handleSetupPost: SetupHandler = async (request, isSetupComplete) => {
  logDebug("Setup", "POST request received");

  const csrf = await requireCsrfForm(request, () => {
    logError({ code: ErrorCode.AUTH_CSRF_MISMATCH, detail: "setup form" });
    return htmlResponse(setupPage(csrfInvalidFormMessage()), 403);
  });
  if (!csrf.ok) return csrf.response;
  clearSavedFormData();
  if (await isSetupComplete()) return htmlResponse(setupConflictPage(), 409);

  const { form } = csrf;
  const country = (form.get("country") || DEFAULT_COUNTRY).trim().toUpperCase();
  const validation = validateSetupForm(form, country);
  if (!validation.valid) {
    logError({ code: ErrorCode.VALIDATION_FORM, detail: "setup" });
    await signCsrfToken();
    const page = setupPage(
      validation.error,
      form.get("adminUsername"),
      isValidCountry(country) ? country : DEFAULT_COUNTRY,
    );
    return htmlResponse(page, 422);
  }

  logDebug("Setup", "Form validation passed, completing setup...");

  try {
    await settings.setup.complete(
      validation.username,
      validation.password,
      validation.country,
    );
    await logActivity("Initial setup completed");
    logDebug("Setup", "Setup completed successfully!");
    return redirectResponse("/setup/complete");
  } catch (error) {
    if (error instanceof SetupAlreadyCompleteError) {
      return htmlResponse(setupConflictPage(), 409);
    }
    logDbError("setup completion", error);
    throw error;
  }
};

/**
 * Handle GET /setup/complete - setup success page
 */
const handleSetupComplete = async (
  isSetupComplete: SetupCheck,
): Promise<Response> => {
  if (!(await isSetupComplete())) {
    return redirectResponse("/setup/");
  }
  return htmlResponse(setupCompletePage());
};

/**
 * Create setup router with injected isSetupComplete dependency
 * Uses factory pattern since setup routes need to check completion status
 */
export const createSetupRouter = (
  isSetupComplete: () => Promise<boolean>,
): ReturnType<typeof createRouter> => {
  const setupRoutes = defineRoutes({
    "GET /setup": (request) => handleSetupGet(request, isSetupComplete),
    "GET /setup/complete": () => handleSetupComplete(isSetupComplete),
    "POST /setup": (request) => handleSetupPost(request, isSetupComplete),
  });

  return createRouter(setupRoutes);
};
