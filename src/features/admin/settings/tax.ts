import { settings } from "#db/settings.ts";
import { t } from "#i18n";
import type { SettingsFormValues } from "#routes/admin/settings/form-handler.ts";
import { staleEditMessage } from "#shared/flash-context.ts";
import { parseJsonOrNull } from "#shared/read-json.ts";
import { SETTINGS_FORMS } from "#shared/settings/forms.ts";
import { type TaxPolicy, TaxPolicySchema } from "#shared/tax/types.ts";
import { parseOrNull } from "#shared/validation/parse.ts";

type TaxValues = SettingsFormValues<typeof SETTINGS_FORMS.tax>;

type TaxFormResult =
  | { ok: true; policy: TaxPolicy; expected: TaxPolicy }
  | { ok: false; error: string };

/** The rate box's own `pattern`, matched against the whole text the way the
 *  browser matches it. */
const TAX_RATE_PATTERN = new RegExp(
  `^(?:${SETTINGS_FORMS.tax.fields()[1].pattern})$`,
);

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

/** Reads the tax form. The form definition already refused a mode that the
 *  radios do not offer. */
export const parseTaxSettings = (values: TaxValues): TaxFormResult => {
  const { expectedTax, taxMode, taxRate } = values;
  const expected = parseOrNull(TaxPolicySchema, parseJsonOrNull(expectedTax));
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

/** Distinguish invalid entries from a change to the stored policy. */
export const saveTaxSettings = async (values: TaxValues) => {
  const parsed = parseTaxSettings(values);
  if (!parsed.ok) return { error: parsed.error, status: 422 };
  const saved = await settings.update.tax(parsed.policy, parsed.expected);
  return saved
    ? null
    : { error: staleEditMessage(t("settings.tax_stale")), status: 409 };
};
