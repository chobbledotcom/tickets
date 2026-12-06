import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import type { QuestionWithAnswers } from "#db/question-types.ts";
import type * as Answers from "#shared/email/answers.ts";
import type { EmailEntry } from "#shared/email.ts";
import { requireValue } from "#shared/required-value.ts";
import { makeTestEntry } from "#test-utils/factories.ts";
import { testAnswer } from "#test-utils/factories-questions.ts";

type StagedAnswerHelpers = Pick<
  typeof Answers,
  | "eachAnswerOnce"
  | "entryKey"
  | "heldFreeTexts"
  | "orderAnswerLines"
  | "withoutMemberNames"
>;

export const registerStagedAnswerTests = ({
  eachAnswerOnce,
  entryKey,
  heldFreeTexts,
  orderAnswerLines,
  withoutMemberNames,
}: StagedAnswerHelpers): void => {
  describe("order answer lines from staged question data", () => {
    const question = (
      id: number,
      text: string,
      answers: { id: number; text: string }[],
      opts: {
        answerLevel?: QuestionWithAnswers["answerLevel"];
        assignAll?: boolean;
        displayType?: "radio" | "free_text";
      } = {},
    ) => ({
      answerLevel: opts.answerLevel ?? "booking",
      answers: answers.map((a) =>
        testAnswer({ id: a.id, questionId: id, text: a.text }),
      ),
      assignAll: opts.assignAll ?? false,
      displayType: opts.displayType ?? "radio",
      id,
      text,
    });

    const chosen = new Map([[7, [31, 32]]]);
    const ctx = (
      questions: QuestionWithAnswers[],
      freeTexts: Answers.FreeTextAnswers = new Map(),
    ): Answers.QuestionContext => ({
      chosenByAttendee: chosen,
      freeTexts,
      names: {
        listings: new Map([
          [101, "Disco A"],
          [102, "Disco B"],
        ]),
        packages: new Map(),
      },
      questionListingMap: new Map([
        [11, [101]],
        [12, [101]],
        [13, [101, 102]],
      ]),
      questions,
    });

    const pupilName = question(13, "Pupil name", [], {
      answerLevel: "quantity",
      displayType: "free_text",
    });

    test("merges free-text answers with choice answers in question order", () => {
      const entry = makeTestEntry({ id: 101 }, { id: 7 });
      const lines = orderAnswerLines(
        [entry],
        ctx(
          [
            question(11, "Any allergies?", [{ id: 31, text: "Peanuts" }]),
            question(12, "Anything else?", [], { displayType: "free_text" }),
          ],
          new Map([["12", "Coming by bus"]]),
        ),
      );

      expect(lines.get(entryKey(entry))).toEqual([
        { question: "Any allergies?", text: "Peanuts" },
        { question: "Anything else?", text: "Coming by bus" },
      ]);
    });

    test("asks an assign-all question on every listing", () => {
      const entry = makeTestEntry({ id: 999 }, { id: 7 });
      const lines = orderAnswerLines(
        [entry],
        ctx([
          question(11, "Club member?", [{ id: 31, text: "Yes" }], {
            assignAll: true,
          }),
        ]),
      );

      expect(lines.get(entryKey(entry))).toEqual([
        { question: "Club member?", text: "Yes" },
      ]);
    });

    test("shows each line answer under its listing's entry, named by its line and ticket", () => {
      const discoA = makeTestEntry({ id: 101 }, { id: 7 });
      const discoB = makeTestEntry({ id: 102 }, { id: 7 });
      const lines = orderAnswerLines(
        [discoA, discoB],
        ctx(
          [pupilName],
          new Map([
            ["question13_line101_0_0_ticket0", "Sam"],
            ["question13_line101_0_0_ticket1", "Sam"],
            ["question13_line102_0_0_ticket0", "Ben"],
          ]),
        ),
      );

      const forDiscoA = requireValue(
        lines.get(entryKey(discoA)),
        "Disco A has no answer lines",
      );
      expect([forDiscoA, lines.get(entryKey(discoB))]).toEqual([
        [
          {
            line_scoped: true,
            question: "Pupil name (Disco A, item 1)",
            text: "Sam",
          },
          {
            line_scoped: true,
            question: "Pupil name (Disco A, item 2)",
            text: "Sam",
          },
        ],
        [
          {
            line_scoped: true,
            question: "Pupil name (Disco B, item 1)",
            text: "Ben",
          },
        ],
      ]);
      expect(eachAnswerOnce(forDiscoA)).toHaveLength(2);
    });

    test("omits a free-text question when no text was held for it", () => {
      const entry = makeTestEntry({ id: 101 }, { id: 7 });
      const lines = orderAnswerLines(
        [entry],
        ctx([question(12, "Anything else?", [], { displayType: "free_text" })]),
      );

      expect(lines.get(entryKey(entry))).toEqual([]);
    });

    const LINE_SLOT = { listingId: 101, packageGroupId: 0, parentListingId: 0 };
    const held = (startAt: string | null, text: string, unit = 0) =>
      ({ ...LINE_SLOT, questionId: 13, startAt, text, unit }) as const;
    const pupilLines = (
      entries: EmailEntry[],
      freeTexts: Answers.FreeTextAnswers,
      packages = new Map<number, string>(),
    ) => {
      const lines = orderAnswerLines(entries, {
        ...ctx([pupilName], freeTexts),
        names: {
          listings: new Map([
            [101, "Disco A"],
            [102, "Parent A"],
            [103, "Parent B"],
          ]),
          packages,
        },
      });
      return entries.map((entry) => lines.get(entryKey(entry)));
    };

    test("keeps a child's answers apart for its two parents", () => {
      const entry = makeTestEntry({ id: 101 }, { id: 7 });
      const entries = [102, 103].map((parent_listing_id) => ({
        ...entry,
        attendee: { ...entry.attendee, parent_listing_id },
      }));
      const answers = pupilLines(
        entries,
        new Map([
          ["question13_line101_102_0_ticket0", "Sam"],
          ["question13_line101_103_0_ticket0", "Ben"],
        ]),
      );
      expect(answers.map((rows) => rows?.map(({ text }) => text))).toEqual([
        ["Sam"],
        ["Ben"],
      ]);
    });

    test("keeps a package row's answers apart from a plain row of the same listing", () => {
      const [plain, packaged] = pupilLines(
        [
          makeTestEntry({ id: 101 }, { id: 7, package_group_id: 0 }),
          makeTestEntry({ id: 101 }, { id: 7, package_group_id: 5 }),
        ],
        new Map([
          ["question13_line101_0_0_ticket0", "Sam"],
          ["question13_line101_0_5_ticket0", "Ben"],
        ]),
        new Map([[5, "Party Pack"]]),
      );

      expect(plain).toEqual([
        {
          line_scoped: true,
          question: "Pupil name (Disco A, item 1)",
          text: "Sam",
        },
      ]);
      expect(packaged).toEqual([
        {
          concealedQuestion: "Pupil name (Party Pack, item 1)",
          line_scoped: true,
          question: "Pupil name (Disco A in Party Pack, item 1)",
          text: "Ben",
        },
      ]);
      expect(packaged?.map(withoutMemberNames)).toEqual([
        { question: "Pupil name (Party Pack, item 1)", text: "Ben" },
      ]);
    });

    test("leaves a held booking text out of a line question's lines", () => {
      const [lines] = pupilLines(
        [makeTestEntry({ id: 101 }, { id: 7 })],
        new Map([
          ["12", "Coming by bus"],
          ["question13_line101_0_0_ticket0", "Sam"],
        ]),
      );

      expect(lines).toEqual([
        {
          line_scoped: true,
          question: "Pupil name (Disco A, item 1)",
          text: "Sam",
        },
      ]);
    });

    test("keeps the answers of one slot on two dates apart", () => {
      const texts = heldFreeTexts(
        [],
        [
          held("2026-09-07T10:00:00.000Z", "Sam"),
          held("2026-09-08T10:00:00.000Z", "Ben"),
        ],
      );

      const answered = pupilLines(
        [
          makeTestEntry({ id: 101 }, { date: "2026-09-07", id: 7 }),
          makeTestEntry({ id: 101 }, { date: "2026-09-08", id: 7 }),
        ],
        texts,
      ).map((lines) => lines?.map(({ text }) => text));

      expect(answered).toEqual([["Sam"], ["Ben"]]);
    });

    test("gives the answer of a row with no date to the entry with no date", () => {
      const answered = pupilLines(
        [
          makeTestEntry({ id: 101 }, { date: "2026-09-07", id: 7 }),
          makeTestEntry({ id: 101 }, { date: null, id: 7 }),
        ],
        heldFreeTexts([], [held(null, "Sam")]),
      ).map((lines) => lines?.map(({ text }) => text));

      expect(answered).toEqual([[], ["Sam"]]);
    });
  });
};
