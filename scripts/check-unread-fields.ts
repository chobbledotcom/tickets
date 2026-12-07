import { consoleOutput } from "#scripts/check-report.ts";
import { UNREAD_FIELD_EXEMPTION_RULES } from "#scripts/unread-fields/exemptions.ts";
import { runUnreadFieldsCheck } from "#scripts/unread-fields/run-check.ts";
import { scanUnreadFields } from "#scripts/unread-fields/scan.ts";

const code = await runUnreadFieldsCheck(Deno.cwd(), consoleOutput, {
  rules: UNREAD_FIELD_EXEMPTION_RULES,
  scan: scanUnreadFields,
});
Deno.exit(code);
