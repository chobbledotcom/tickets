import * as v from "valibot";
import { resultRows, withTransaction } from "#db/client.ts";
import { settingsVersionIncrement } from "#db/settings/cache.ts";
import {
  publishStoredSetting,
  settingUpsert,
} from "#db/settings/raw-writes.ts";
import { parseTaxPolicy, serializeTaxPolicy } from "#db/settings/tax-codec.ts";
import { sql } from "#db/sql.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";
import { sameTaxPolicy } from "#shared/tax/transitions.ts";
import { type TaxPolicy, TaxPolicySchema } from "#shared/tax/types.ts";

export { parseTaxPolicy, serializeTaxPolicy };

export const updateTaxPolicy = async (
  policy: TaxPolicy,
  expectedPolicy?: TaxPolicy,
): Promise<boolean> => {
  const stored = serializeTaxPolicy(policy);
  if (expectedPolicy !== undefined) v.parse(TaxPolicySchema, expectedPolicy);
  const committed = await withTransaction(
    async (tx) => {
      const result = await tx.execute(
        sql`SELECT value FROM settings WHERE key = ${CONFIG_KEYS.TAX}`,
      );
      const [row] = resultRows<{ value: string }>(result);
      const current = parseTaxPolicy(row?.value ?? "");
      if (
        expectedPolicy !== undefined &&
        !sameTaxPolicy(current, expectedPolicy)
      )
        return false;
      await tx.batch([
        settingUpsert([CONFIG_KEYS.TAX, stored]),
        settingsVersionIncrement(),
      ]);
      return true;
    },
    { invalidateCaches: false },
  );
  if (!committed) return false;
  publishStoredSetting(CONFIG_KEYS.TAX, stored);
  return true;
};
