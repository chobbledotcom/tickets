import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import type {
  LineTextAnswer,
  QuestionWithAnswers,
} from "#db/question-types.ts";
import { generateAttendeesCsv } from "#routes/admin/attendees-csv.ts";
import { testAttendee } from "#test-utils/factories.ts";
import type { Attendee } from "#types";

/** Build a question with answers that each have a distinct numeric id. */
const question = (
  id: number,
  text: string,
  answers: { id: number; text: string }[],
): QuestionWithAnswers => ({
  answerLevel: "booking",
  answers: answers.map((a, i) => ({
    active: true,
    id: a.id,
    questionId: id,
    sortOrder: i,
    text: a.text,
  })),
  assignAll: false,
  displayType: "radio",
  id,
  text,
});

const SIZE_Q = question(1, "T-shirt Size", [
  { id: 10, text: "Small" },
  { id: 11, text: "Large" },
]);

const DIET_Q = question(2, "Dietary Requirements", [
  { id: 20, text: "None" },
  { id: 21, text: "Vegetarian" },
]);

const NOTES_Q: QuestionWithAnswers = {
  answerLevel: "booking",
  answers: [],
  assignAll: false,
  displayType: "free_text",
  id: 3,
  text: "Notes",
};

const csvWithQuestions = (
  attendees: Parameters<typeof generateAttendeesCsv>[0],
  questions: QuestionWithAnswers[],
  attendeeAnswerMap: Map<number, number[]>,
): string[] =>
  generateAttendeesCsv(attendees, false, undefined, {
    attendeeAnswerMap,
    questions,
  }).split("\n");

/** CSV lines for one attendee and their free-text answer to "Notes". */
const freeTextCsv = (answer: string): string[] =>
  generateAttendeesCsv([testAttendee({ id: 1 })], false, undefined, {
    attendeeAnswerMap: new Map(),
    questions: [NOTES_Q],
    textAnswerMap: new Map([[1, new Map([[3, answer]])]]),
  }).split("\n");

/** A free-text question that asks once for each booking row, or once for
 * each ticket of a row. */
const lineQuestion = (
  id: number,
  text: string,
  answerLevel: "listing" | "quantity" = "listing",
): QuestionWithAnswers => ({ ...NOTES_Q, answerLevel, id, text });

const PUPIL_Q = lineQuestion(4, "Pupil name");
const GLOW_Q = lineQuestion(5, "Glow name");
const TICKET_Q = lineQuestion(4, "Pupil name", "quantity");

type CsvLineAnswer = LineTextAnswer & {
  bookingPackageGroupId: number;
  quantity: number;
  startAt: string | null;
};

/** One stored answer for a ticket of a booking row. */
const lineAnswer = (
  questionId: number,
  text: string,
  {
    packageGroupId = 0,
    parentListingId = 0,
    quantity = 1,
    startAt = null as string | null,
    unit = 0,
  } = {},
): CsvLineAnswer => ({
  bookingPackageGroupId: packageGroupId,
  listingId: 1,
  packageGroupId: parentListingId === 0 ? packageGroupId : 0,
  parentListingId,
  quantity,
  questionId,
  startAt,
  text,
  unit,
});

/** CSV lines for Alice and Bob with these line answers. */
const lineAnswerCsv = (
  questions: QuestionWithAnswers[],
  aliceQuantity: number,
  answers: [number, CsvLineAnswer[]][],
): string[] =>
  generateAttendeesCsv(
    [
      testAttendee({ id: 1, name: "Alice", quantity: aliceQuantity }),
      testAttendee({ id: 2, name: "Bob" }),
    ],
    false,
    undefined,
    {
      attendeeAnswerMap: new Map(),
      lineAnswerMap: new Map(answers),
      questions,
    },
  ).split("\n");

describe("CSV with custom questions", () => {
  test("appends question text columns after the ticket URL column", () => {
    const [header] = csvWithQuestions(
      [testAttendee()],
      [SIZE_Q, DIET_Q],
      new Map(),
    );
    expect(header!.endsWith(",T-shirt Size,Dietary Requirements")).toBe(true);
  });

  test("renders the selected answer text in the column for its question", () => {
    const alice = testAttendee({ id: 1, name: "Alice" });
    const bob = testAttendee({ id: 2, name: "Bob" });
    const [, aliceRow, bobRow] = csvWithQuestions(
      [alice, bob],
      [SIZE_Q, DIET_Q],
      new Map([
        [1, [10, 21]], // Alice: Small, Vegetarian
        [2, [11, 20]], // Bob: Large, None
      ]),
    );
    // Question columns are the last two: ...,<size>,<diet>
    expect(aliceRow!.endsWith(",Small,Vegetarian")).toBe(true);
    expect(bobRow!.endsWith(",Large,None")).toBe(true);
  });

  test("renders free-text answers from the text-answer map", () => {
    const [header, row] = freeTextCsv("Coeliac, no nuts");
    expect(header!.endsWith(",Notes")).toBe(true);
    expect(row!.endsWith(',"Coeliac, no nuts"')).toBe(true);
  });

  test("leaves a free-text column blank when the attendee gave no text answer", () => {
    const [, row] = generateAttendeesCsv(
      [testAttendee({ id: 1 })],
      false,
      undefined,
      {
        attendeeAnswerMap: new Map(),
        questions: [NOTES_Q],
        textAnswerMap: new Map(),
      },
    ).split("\n");
    expect(row!.endsWith(",")).toBe(true);
  });

  test("stops a free-text answer that starts like a spreadsheet formula", () => {
    const [, row] = freeTextCsv("=2+5*9");
    expect(row!.endsWith(',"\t=2+5*9"')).toBe(true);
  });

  test("leaves the question column blank when the attendee did not answer it", () => {
    const [, row] = csvWithQuestions(
      [testAttendee({ id: 1 })],
      [SIZE_Q, DIET_Q],
      new Map([[1, [10]]]), // answered size only
    );
    // Expect the two trailing question cells to be "Small" and "" (blank)
    expect(row!.endsWith(",Small,")).toBe(true);
  });

  test("leaves all question columns blank when the attendee map has no entry", () => {
    const [, row] = csvWithQuestions(
      [testAttendee({ id: 1 })],
      [SIZE_Q, DIET_Q],
      new Map(),
    );
    expect(row!.endsWith(",,")).toBe(true);
  });

  test("escapes commas in question text", () => {
    const commaQuestion = question(3, "Name, as printed on ticket", [
      { id: 30, text: "Y" },
    ]);
    const [header] = csvWithQuestions(
      [testAttendee({ id: 1 })],
      [commaQuestion],
      new Map([[1, [30]]]),
    );
    assertStringIncludes(header ?? "", '"Name, as printed on ticket"');
  });

  test("escapes commas in answer text", () => {
    const q = question(4, "Allergies", [
      { id: 40, text: "Nuts, dairy" },
      { id: 41, text: "None" },
    ]);
    const [, row] = csvWithQuestions(
      [testAttendee({ id: 1 })],
      [q],
      new Map([[1, [40]]]),
    );
    assertStringIncludes(row ?? "", '"Nuts, dairy"');
  });

  test("escapes quotes in answer text per RFC 4180", () => {
    const q = question(5, "Quote", [{ id: 50, text: 'She said "hi"' }]);
    const [, row] = csvWithQuestions(
      [testAttendee({ id: 1 })],
      [q],
      new Map([[1, [50]]]),
    );
    assertStringIncludes(row ?? "", '"She said ""hi"""');
  });

  test("ignores answer IDs that do not belong to any of the provided questions", () => {
    const [, row] = csvWithQuestions(
      [testAttendee({ id: 1 })],
      [SIZE_Q],
      new Map([[1, [999, 10]]]), // 999 is stale / unknown, 10 matches Small
    );
    // The unknown answer must not leak into the column or appear as "undefined"
    expect(row!.endsWith(",Small")).toBe(true);
    assert(!(row ?? "").includes("undefined"));
  });

  test("leaves a free-text cell empty when the attendee wrote nothing", () => {
    const [, row] = generateAttendeesCsv(
      [testAttendee({ id: 1 })],
      false,
      undefined,
      { attendeeAnswerMap: new Map(), questions: [NOTES_Q] },
    ).split("\n");
    expect(row!.endsWith(",")).toBe(true);
  });

  test("omits question columns entirely when questionData is not provided", () => {
    const [header, row] = generateAttendeesCsv([testAttendee()]).split("\n");
    // The header should end with "Ticket URL" — no trailing question columns
    expect(header!.endsWith("Ticket URL")).toBe(true);
    // And the data row should have the same number of cells (commas) as the header
    expect(row!.split(",").length).toBe(header!.split(",").length);
  });

  /** Line answers in a CSV: the question, Alice's booked quantity, each
   * attendee's answers, and how the header and two rows end. */
  const LINE_CSVS: [
    string,
    QuestionWithAnswers,
    number,
    [number, CsvLineAnswer[]][],
    string,
    [string, string],
  ][] = [
    [
      "a question for each line takes one column regardless of quantity",
      GLOW_Q,
      4,
      [[1, [lineAnswer(5, "Kit", { quantity: 4 })]]],
      ",Glow name",
      [",Kit", ","],
    ],
    [
      "keeps a listing answer out of the export if that row is no longer booked",
      GLOW_Q,
      4,
      [[1, [lineAnswer(5, "Kit", { quantity: 0 })]]],
      ",Glow name",
      [",", ","],
    ],
    [
      "ticket columns follow the largest booking without shifting answers into gaps",
      TICKET_Q,
      4,
      [
        [
          1,
          [
            lineAnswer(4, "Ava", { quantity: 4 }),
            lineAnswer(4, "Amy", { quantity: 4, unit: 2 }),
          ],
        ],
        [2, [lineAnswer(4, "Ben"), lineAnswer(4, "Bea", { unit: 2 })]],
      ],
      ",Pupil name (ticket 1),Pupil name (ticket 2),Pupil name (ticket 3),Pupil name (ticket 4)",
      [",Ava,,Amy,", ",Ben,,,"],
    ],
    [
      "an answer for a ticket that is no longer booked stays out of the ticket columns",
      TICKET_Q,
      1,
      [[1, [lineAnswer(4, "Ava"), lineAnswer(4, "Amy", { unit: 1 })]]],
      ",Pupil name (ticket 1)",
      [",Ava", ","],
    ],
    [
      "a question for each ticket has a column for each booked ticket even with no answers",
      TICKET_Q,
      2,
      [],
      ",Pupil name (ticket 1),Pupil name (ticket 2)",
      [",,", ",,"],
    ],
  ];

  for (const [
    name,
    asked,
    quantity,
    answers,
    headerEnd,
    rowEnds,
  ] of LINE_CSVS) {
    test(name, () => {
      const lines = lineAnswerCsv([asked], quantity, answers).slice(0, 3);
      const ends = [headerEnd, ...rowEnds];

      expect(lines.map((line, at) => line.slice(-ends[at]!.length))).toEqual(
        ends,
      );
    });
  }

  /** One attendee with two booking rows of one listing: the rows that the
   * export holds, the attendee's answers, and how each row ends. A row holds
   * only the answers of its own booking row. */
  const ROW_CSVS: [
    string,
    QuestionWithAnswers,
    Partial<Attendee>[],
    CsvLineAnswer[],
    string[],
  ][] = [
    [
      "a standalone row and a package row",
      PUPIL_Q,
      [{ package_group_id: 0 }, { package_group_id: 9 }],
      [lineAnswer(4, "Ann"), lineAnswer(4, "Ben", { packageGroupId: 9 })],
      [",Ann", ",Ben"],
    ],
    [
      "the same listing under two parents",
      GLOW_Q,
      [{ parent_listing_id: 3 }, { parent_listing_id: 4 }],
      [
        lineAnswer(5, "Kit", { parentListingId: 3 }),
        lineAnswer(5, "Kim", { parentListingId: 4 }),
      ],
      [",Kit", ",Kim"],
    ],
    [
      "the same listing under two parents that each sit in a package",
      GLOW_Q,
      [
        { package_group_id: 9, parent_listing_id: 3 },
        { package_group_id: 9, parent_listing_id: 4 },
      ],
      [
        lineAnswer(5, "Kit", { packageGroupId: 9, parentListingId: 3 }),
        lineAnswer(5, "Kim", { packageGroupId: 9, parentListingId: 4 }),
      ],
      [",Kit", ",Kim"],
    ],
    [
      "the same listing under the same parent with and without a package",
      GLOW_Q,
      [{ parent_listing_id: 3 }, { package_group_id: 9, parent_listing_id: 3 }],
      [
        lineAnswer(5, "Kit", { parentListingId: 3 }),
        lineAnswer(5, "Kim", { packageGroupId: 9, parentListingId: 3 }),
      ],
      [",Kit", ",Kim"],
    ],
    [
      "the same listing on two dates",
      PUPIL_Q,
      [{ date: "2026-06-01" }, { date: "2026-06-08" }],
      [
        lineAnswer(4, "Ann", { startAt: "2026-06-01T00:00:00Z" }),
        lineAnswer(4, "Ben", { startAt: "2026-06-08T00:00:00Z" }),
      ],
      [",Ann", ",Ben"],
    ],
  ];

  for (const [name, asked, rows, answers, rowEnds] of ROW_CSVS) {
    test(`an attendee with ${name} exports each row with its own answers`, () => {
      const lines = generateAttendeesCsv(
        rows.map((row) => testAttendee({ id: 1, ...row })),
        false,
        undefined,
        {
          attendeeAnswerMap: new Map(),
          lineAnswerMap: new Map([[1, answers]]),
          questions: [asked],
        },
      ).split("\n");

      expect(
        lines.slice(1).map((line, at) => line.slice(-rowEnds[at]!.length)),
      ).toEqual(rowEnds);
      expect(lines.slice(1).map((line) => line.split(",").length)).toEqual([
        lines[0]!.split(",").length,
        lines[0]!.split(",").length,
      ]);
    });
  }
  test("scopes per-ticket columns to listings that ask the question", () => {
    const lines = generateAttendeesCsv(
      [
        testAttendee({ id: 1, listing_id: 1, name: "Alice", quantity: 2 }),
        testAttendee({ id: 2, listing_id: 2, name: "Bob", quantity: 5 }),
      ],
      false,
      undefined,
      {
        attendeeAnswerMap: new Map(),
        lineAnswerMap: new Map([
          [
            1,
            [
              lineAnswer(4, "Ava", { quantity: 2 }),
              lineAnswer(4, "Amy", { quantity: 2, unit: 1 }),
            ],
          ],
        ]),
        questionListingMap: new Map([[4, [1]]]),
        questions: [TICKET_Q],
      },
    ).split("\n");

    expect(
      lines[0]!.endsWith(",Pupil name (ticket 1),Pupil name (ticket 2)"),
    ).toBe(true);
    expect(lines[1]!.endsWith(",Ava,Amy")).toBe(true);
    expect(lines[2]!.endsWith(",,")).toBe(true);
  });
});
