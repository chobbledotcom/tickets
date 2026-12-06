import { commandDeps, printReport } from "#scripts/importers/command.ts";
import {
  parseReviewOptions,
  REVIEW_USAGE,
  ReviewUsageError,
} from "#scripts/importers/reviews/flags.ts";
import { runReviewImport } from "#scripts/importers/reviews/import.ts";
import { errorMessage } from "#shared/error-message.ts";

export const main = async (args: readonly string[]): Promise<number> => {
  try {
    const options = parseReviewOptions(args);
    const report = await runReviewImport(options, await commandDeps(options));
    return printReport(report, report.summary.errors);
  } catch (error) {
    console.error(errorMessage(error));
    if (error instanceof ReviewUsageError) {
      console.error(Object.values(REVIEW_USAGE).join("\n"));
      return 2;
    }
    return 1;
  }
};
