/**
 * The answers each admin record's commands give follow from its declaration.
 * The checks are types: a wrong answer type fails the typecheck.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type {
  EmailTemplateRow,
  emailTemplateRecord,
} from "#features/bulk-email/template-record.ts";
import type { groupRecord } from "#features/groups/record.ts";
import type { Holiday } from "#features/holidays/db.ts";
import type { holidayRecord } from "#features/holidays/record.ts";
import type { imageRecord } from "#features/images/record.ts";
import type { listingRecord } from "#shared/records/listings.ts";
import type {
  Deleted,
  DeleteVerdict,
  Missing,
  WriteVerdict,
  Written,
} from "#shared/rest/record.ts";

/** True when the two types are the same type. */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

/** The answer one command gives. */
type AnswerOf<Command extends (...args: never[]) => unknown> = Awaited<
  ReturnType<Command>
>;

describe("the answers a record declares", () => {
  it("each command answers only what its declaration can give", () => {
    const answers: [
      Same<AnswerOf<typeof holidayRecord.remove>, Deleted | Missing>,
      Same<AnswerOf<typeof imageRecord.remove>, DeleteVerdict>,
      Same<AnswerOf<typeof groupRecord.remove>, DeleteVerdict>,
      Same<AnswerOf<typeof listingRecord.remove>, DeleteVerdict>,
      Same<AnswerOf<typeof holidayRecord.create>, WriteVerdict<Holiday>>,
      Same<
        AnswerOf<typeof emailTemplateRecord.create>,
        Written<EmailTemplateRow> | Missing
      >,
    ] = [true, true, true, true, true, true];
    expect(answers).toEqual([true, true, true, true, true, true]);
  });
});
