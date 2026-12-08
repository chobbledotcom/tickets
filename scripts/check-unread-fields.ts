import { consoleOutput } from "#scripts/check-report.ts";
import { runUnreadFieldsCheck } from "#scripts/unread-fields/run-check.ts";
import { scanUnreadFields } from "#scripts/unread-fields/scan.ts";

const code = await runUnreadFieldsCheck(Deno.cwd(), consoleOutput, {
  scan: scanUnreadFields,
});
Deno.exit(code);
