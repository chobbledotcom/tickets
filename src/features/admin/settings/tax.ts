import { parseTaxPolicy } from "#db/settings/tax.ts";
import { settings } from "#db/settings.ts";
import type { SettingsFormValues } from "#features/admin/settings/form-handler.ts";
import { t } from "#i18n";
import {
  type SETTINGS_FORMS,
  TAX_RATE_INPUT_PATTERN,
} from "#shared/settings/forms.ts";
import type { TaxPolicy } from "#shared/tax/types.ts";

type TaxValues = SettingsFormValues<typeof SETTINGS_FORMS.tax>;

type TaxFormResult =
  | { ok: true; policy: TaxPolicy; expected: TaxPolicy }
  | { ok: false; error: string };

/** The rate box's own `pattern`, matched against the whole text the way the
 *  browser matches it. */
const TAX_RATE_PATTERN = new RegExp(`^(?:${TAX_RATE_INPUT_PATTERN})$`);

/** Reads the posted rate into basis points: "12" or "12.5" or "12.50". The
 * settings page shows one error for every bad rate, so the parser carries no
 * message of its own. */
const parseTaxRate = (
  raw: string,
): { ok: true; rateBasisPoints: number } | { ok: false } => {
  if (!TAX_RATE_PATTERN.test(raw)) return { ok: false };
  const [whole, fraction = ""] = raw.split(".");
  const rateBasisPoints = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(rateBasisPoints)) return { ok: false };
  return { ok: true, rateBasisPoints };
};

const tryParseTaxPolicy = (raw: string): TaxPolicy | null => {
  if (!raw) return null;
  try {
    return parseTaxPolicy(raw);
  } catch {
    return null;
  }
};

/** Reads the tax form. The form definition already refused a mode that the
 *  radios do not offer. */
export const parseTaxSettings = (values: TaxValues): TaxFormResult => {
  const { expectedTax, taxMode, taxRate } = values;
  const expected = tryParseTaxPolicy(expectedTax);
  if (expected === null) return { error: t("settings.tax_invalid"), ok: false };
  if (taxMode === "none" && taxRate === "")
    return { expected, ok: true, policy: { mode: "none" } };
  const rate = parseTaxRate(taxRate);
  if (!rate.ok) return { error: t("settings.tax_rate_invalid"), ok: false };
  return {
    expected,
    ok: true,
    policy:
      taxMode === "none"
        ? { mode: "none" }
        : { mode: taxMode, rateBasisPoints: rate.rateBasisPoints },
  };
};

/** Saves the tax form. The result is the refusal message, or null when the
 *  policy saved. The save refuses a stored policy that moved since the form
 *  opened. */
export const saveTaxSettings = async (
  values: TaxValues,
): Promise<string | null> => {
  const parsed = parseTaxSettings(values);
  if (!parsed.ok) return parsed.error;
  const saved = await settings.update.tax(parsed.policy, parsed.expected);
  return saved ? null : t("settings.tax_stale");
};
