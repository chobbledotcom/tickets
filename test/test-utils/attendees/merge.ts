import { expect } from "@std/expect";
import { getAttendeesByTokens } from "#db/attendees/tokens.ts";
import type { Answer, Question } from "#db/question-types.ts";
import { getAttendeeAnswersByQuestion } from "#db/questions/attendee-answers/reads.ts";
import { listingQuestions } from "#db/questions/queries.ts";
import { records } from "#db/record-table.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  expectFlash,
  expectFormError,
} from "#test-utils/assertions/redirect.ts";
import { saveAttendeeAnswers } from "#test-utils/attendees/helpers.ts";
import { extractInputValue } from "#test-utils/csrf.ts";
import { createTestAttendeeDirect } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";
import type { Attendee, Listing } from "#types";

/** A slot for one of the optional contact fields on a direct attendee booking. */
type DirectBooking = {
  name?: string;
  email?: string;
  quantity?: number;
  phone?: string;
  address?: string;
  special_instructions?: string;
};

/** Extract mergeVersion from the merge preview HTML page. */
export const getMergeVersion = async (
  targetId: number,
  sourceToken: string,
): Promise<string> => {
  const page = await adminGet(
    `/admin/attendees/${targetId}/actions?token=${encodeURIComponent(
      sourceToken,
    )}`,
  );
  const html = await page.text();
  return requireValue(
    extractInputValue(html, "mergeVersion"),
    "Merge preview did not admit a merge form",
  );
};

/** A merge pair: a "Jane Doe" target on one listing and a "John Smith" source
 *  (with its ticket token) on a second listing named "E2". Pass
 *  `sameListing` to put both on the same listing (booking conflict). Extra
 *  PII (`phone`/`address`/`special_instructions`) is forwarded to
 *  `createTestAttendeeDirect`; used by the merge-panel preview tests
 *  that exercise "source has empty phone" / "address differs" branches. */
export const mergePair = async (
  opts: {
    sameListing?: boolean;
    target?: DirectBooking;
    source?: DirectBooking;
    listingOpts?: Parameters<typeof createTestListing>[0];
  } = {},
): Promise<{
  listing1: Listing;
  listing2: Listing | null;
  target: Attendee;
  source: Attendee;
  sourceToken: string;
}> => {
  const listing1 = await createTestListing({
    maxAttendees: 10,
    ...opts.listingOpts,
  });
  const t = opts.target ?? {};
  const { attendee: target } = await createTestAttendeeDirect(
    listing1.id,
    t.name ?? "Jane Doe",
    t.email ?? "jane@example.com",
    t.quantity,
    t.phone,
    t.address,
    t.special_instructions,
  );
  const listing2 = opts.sameListing
    ? null
    : await createTestListing({ maxAttendees: 10, name: "E2" });
  const { attendee: source, token: sourceToken } =
    await createTestAttendeeDirect(
      listing2?.id ?? listing1.id,
      opts.source?.name ?? "John Smith",
      opts.source?.email ?? "john@example.com",
      opts.source?.quantity,
      opts.source?.phone,
      opts.source?.address,
      opts.source?.special_instructions,
    );
  return { listing1, listing2, source, sourceToken, target };
};

/** A `mergePair` where both listings carry the same radio question with
 *  the given answer texts (one or two answers). `a1` is always the first
 *  answer; `a2` is the second when two are passed (the merge answer-conflict
 *  tests use two; the source-only / target-only tests pass one, leaving `a2`
 *  undefined — they never read it). Used by the merge answer conflict tests. */
export const mergePairWithQuestion = async (
  questionText: string,
  answerTexts: string[],
): Promise<{
  a1: Answer;
  a2: Answer | undefined;
  listing1: Listing;
  listing2: Listing | null;
  q: Question;
  source: Attendee;
  sourceToken: string;
  target: Attendee;
}> => {
  const { listing1, listing2, target, source, sourceToken } = await mergePair();
  const q = await records.questions.insert({
    displayType: "radio",
    text: questionText,
  });
  const answers: Answer[] = [];
  for (const [index, text] of answerTexts.entries()) {
    answers.push(
      await records.answers.insert({
        questionId: q.id,
        sortOrder: index,
        text,
      }),
    );
  }
  await listingQuestions.setIds(listing1.id, [q.id]);
  if (listing2) await listingQuestions.setIds(listing2.id, [q.id]);
  return {
    a1: answers[0]!,
    a2: answers[1],
    listing1,
    listing2,
    q,
    source,
    sourceToken,
    target,
  };
};

/** Save answers for the target and/or source of a merge pair. Only the side
 *  whose ids are passed is written, so "source-only" and "target-only" cases
 *  skip the other side entirely — matching the inline code it replaces. */
export const assignMergeAnswers = async (
  targetId: number,
  sourceToken: string,
  assignments: { target?: number[]; source?: number[] },
): Promise<void> => {
  if (assignments.target) {
    await saveAttendeeAnswers(new Map([[targetId, assignments.target]]));
  }
  if (assignments.source) {
    const [source] = await getAttendeesByTokens([sourceToken]);
    await saveAttendeeAnswers(new Map([[source!.id, assignments.source]]));
  }
};

/** Fetch the preview's merge_version, then POST the merge form with the given
 *  extra fields (`answer_<qId>`, `booking_<key>`, PII choices, …). Returns
 *  the redirect response and the version used. */
export const submitMerge = async (
  targetId: number,
  sourceToken: string,
  extra: Record<string, string> = {},
): Promise<{ response: Response; mergeVersion: string }> => {
  const mergeVersion = await getMergeVersion(targetId, sourceToken);
  const { response } = await adminFormPost(
    `/admin/attendees/${targetId}/merge`,
    { mergeVersion, sourceToken, ...extra },
  );
  return { mergeVersion, response };
};

/** Read a merged attendee's answer for one question after a merge POST. Pass
 *  `undefined` for `expectedAnswerId` to assert the answer was cleared.
 *  File-local — only used by the merge helpers below. */
const expectMergeAnswer = async (
  targetId: number,
  questionId: number,
  expectedAnswerId: number | undefined,
): Promise<void> => {
  const finalAnswers = await getAttendeeAnswersByQuestion(targetId);
  if (expectedAnswerId === undefined) {
    expect(finalAnswers.has(questionId)).toBe(false);
  } else {
    expect(finalAnswers.get(questionId)?.answerId).toBe(expectedAnswerId);
  }
};

/** Set up a merge pair with a two-answer question, assign target=a1/source=a2
 *  (the conflict), submit the merge with the given answer `choice`
 *  ("source"/"clear"/"target"), and assert the expected outcome. `nameChoice`
 *  decides the merged person's name (post the source's name to pin the
 *  name-decision wording). The Size, Diet, and Shirt merge-conflict tests all
 *  share this exact shape. Returns the response, the surviving target, and the
 *  pair's pieces so a caller can add extra assertions (e.g. the activity log). */
export const expectAnswerConflictMerged = async (
  questionText: string,
  answerTexts: [string, string],
  choice: "source" | "clear" | "target",
  nameChoice: "source" | "target" = "target",
): Promise<{
  a1: Answer;
  a2: Answer | undefined;
  listing1: Listing;
  response: Response;
  target: Attendee;
}> => {
  const { q, a1, a2, listing1, target, sourceToken } =
    await mergePairWithQuestion(questionText, answerTexts);
  await assignMergeAnswers(target.id, sourceToken, {
    source: [a2!.id],
    target: [a1.id],
  });
  const { response } = await submitMerge(target.id, sourceToken, {
    [`answer${q.id}`]: choice,
    piiName: nameChoice,
  });
  expect(response.status).toBe(303);
  const expected =
    choice === "source" ? a2!.id : choice === "target" ? a1.id : undefined;
  await expectMergeAnswer(target.id, q.id, expected);
  return { a1, a2, listing1, response, target };
};

/** A same-listing merge pair with one booking decision posted for its single
 *  conflict slot, and the surviving target. The booking flash/log tests share
 *  this shape; the caller asserts the outcome's wording. */
export const submitBookingDecision = async (
  bookingChoice: string,
): Promise<{ listing1: Listing; response: Response; target: Attendee }> => {
  const { listing1, target, sourceToken } = await mergePair({
    sameListing: true,
  });
  const { response } = await submitMerge(target.id, sourceToken, {
    [`booking${listing1.id}:null:0:0`]: bookingChoice,
  });
  return { listing1, response, target };
};

/** Submit a `take_source` booking merge decision and check the result. */
export const submitTakeSourceMerge = async (
  targetId: number,
  sourceToken: string,
  listingId: number,
  expectedFlash: string,
  ok: boolean,
): Promise<void> => {
  const { response } = await submitMerge(targetId, sourceToken, {
    [`booking${listingId}:null:0:0`]: "take_source",
  });
  if (ok) expectFlash(response, expect.stringContaining(expectedFlash));
  else await expectFormError(response, expectedFlash, 409);
};

/** Set up a merge pair with a one-answer question, assign the answer to only
 *  `side` ("source"/"target"), submit the merge (no answer choice — the
 *  non-conflicting answer auto-adopts), and assert the survivor keeps the
 *  answer. The source-only and target-only merge tests share this shape. */
export const expectNonConflictingAnswerMerged = async (
  questionText: string,
  answerText: string,
  side: "source" | "target",
): Promise<void> => {
  const { q, a1, target, sourceToken } = await mergePairWithQuestion(
    questionText,
    [answerText],
  );
  await assignMergeAnswers(target.id, sourceToken, { [side]: [a1.id] });
  const { response } = await submitMerge(target.id, sourceToken);
  expect(response.status).toBe(303);
  await expectMergeAnswer(target.id, q.id, a1.id);
};
