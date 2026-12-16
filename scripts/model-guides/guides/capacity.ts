import type { ModelGuide } from "#scripts/model-guides/types.ts";

/** Customer tickets and service events share the same places. */
/* jscpd:ignore-start -- static data, not code */
export const attendeeCapacity: ModelGuide = {
  badOutcome:
    "A failed edit leaves a new line behind, an old tab erases a later save, or a listing accepts too many places.",
  cast: [
    {
      meaning: "One item that a visitor can book, such as a workshop.",
      term: "listing",
    },
    {
      meaning:
        "One stored row that links an attendee to a listing and states a number of places.",
      term: "line",
    },
    {
      meaning:
        "One example listing whose occupied places share a limit. The examples use two dateless slots. Slot one has a limit of three. Slot two has a limit of two.",
      term: "slot",
    },
    {
      meaning:
        "All the database writes for one edit, sent together. The database commits all of them or none.",
      term: "batch",
    },
    {
      meaning:
        "A job that can hold places on a listing. The job can have a date even if it holds no places.",
      term: "service event",
    },
    {
      meaning:
        "The details that the site read before the edit. The name, date and holds can look the same after another save. The encrypted details still change.",
      term: "snapshot",
    },
    {
      meaning:
        "The prepared result of one example run. The fact is not a live customer record.",
      term: "fact",
    },
  ],
  claim:
    "This page follows an edit to a ticket or a service event. An edit saves all changes or none. An old service edit cannot replace a later save.",
  limits: [
    "The examples use two dateless listings with limits of three and two places.",
    "The examples put a second write after the first capacity check. They do not cover every order of writes.",
    "Each service event has at most one hold on each listing. Each save gives the encrypted details a fresh value.",
    "Dated capacity, shared groups, access rights and messages on the page need separate tests.",
    "The model checks safety. It does not prove that an edit eventually finishes.",
  ],
  module: "AttendeeCapacity",
  safety:
    "An edit must respect both slot limits and keep the latest saved details on refusal. Only a service event can release its last line.",
  steps: [
    {
      code: [
        {
          path: "scripts/verify-models/attendee-capacity-seed.ts",
          symbol: "seededClient",
        },
      ],
      rules: ["Init", "TypeOK"],
      title: "Start with an empty example",
      values: [
        { name: "committed", value: "FALSE" },
        { name: "serviceEvent", value: "FALSE" },
        { name: "serviceSafe", value: "TRUE" },
        { name: "slot1Total", value: "0" },
        { name: "slot2Total", value: "0" },
        { name: "lineCount", value: "0" },
      ],
      what: "The model starts before any edit. The seed prepares the production schema and two listings. The seed does not stand for a live database.",
    },
    {
      code: [
        {
          path: "src/shared/db/capacity.ts",
          symbol: "capacityConditionFor",
        },
        {
          path: "src/shared/db/attendees/atomic-update.ts",
          symbol: "lineStatementFor",
        },
      ],
      rules: ["NoOverfill"],
      title: "One line must fit its listing",
      values: [
        {
          name: "slot one",
          value:
            "Three places are occupied. The limit is three. One more place does not fit.",
        },
        {
          name: "slot two",
          value:
            "One place is occupied. The limit is two. One more place fits.",
        },
      ],
      what: "The production capacity condition checks the limit before the line write. A line that does not fit becomes a refused line fact. The rule reads the already occupied places, which can belong to other attendees.",
    },
    {
      code: [
        {
          path: "src/shared/db/attendees/atomic-update.ts",
          symbol: "buildAttendeeEditBatch",
        },
      ],
      rules: ["NoPartialCommit", "RefusalKeepsRows"],
      title: "One edit is one batch",
      values: [
        {
          name: "batch",
          value: "Add one place on slot two, then add two places on slot one.",
        },
        {
          name: "result",
          value:
            "The slot one line does not fit. The batch must not keep the slot two line.",
        },
        { name: "committed", value: "FALSE" },
      ],
      what: "The model checks each customer line against its batch. It reads the row count and both totals before and after each attempt. A refusal must leave all three values intact.",
    },
    {
      code: [
        {
          path: "src/shared/db/attendees/atomic-update.ts",
          symbol: "applyAttendeeAtomicEdit",
        },
      ],
      rules: ["CommittedHoldsLine", "ServiceCoverage"],
      title: "Only a service event can release its last line",
      values: [
        { name: "customer ticket", value: "One line stays after refusal." },
        { name: "service event", value: "Two lines become zero." },
      ],
      what: "A customer ticket must keep a line. A line with zero places still counts. A job can release all its places. Each service example must have a matching batch.",
    },
    {
      code: [
        {
          path: "src/shared/db/attendees/servicing-rules.ts",
          symbol: "servicingStateRevision",
        },
        {
          path: "src/shared/db/attendees/servicing-rules.ts",
          symbol: "servicingRevisionGuardSql",
        },
      ],
      rules: ["CurrentSnapshot", "ExpectedResult"],
      title: "Check for a later save before the first write",
      values: [
        { name: "sameRevisionAtWrite", value: "TRUE" },
        { name: "sameBlobAtWrite", value: "FALSE" },
        { name: "outcome", value: "stale" },
      ],
      what: "A second tab changes the job and then puts the old details back. The first tab still sees a conflict because the encrypted details changed. A change to the date or holds alone also stops the edit. A deleted job gets a separate result.",
    },
    {
      code: [
        {
          path: "src/shared/db/attendees/servicing.ts",
          symbol: "updateServicingEvent",
        },
        {
          path: "scripts/verify-models/attendee-capacity-service.ts",
          symbol: "serviceEdits",
        },
      ],
      rules: ["ServiceFits", "ServiceSaved", "ServiceRefused", "ServiceEditOK"],
      title: "Save the job date and holds together",
      values: [
        {
          name: "release",
          value: "The date changes from 1 April to 3 April. No holds remain.",
        },
        {
          name: "capacity",
          value:
            "A customer takes two places on slot one. The job still has its 1 April date and no holds.",
        },
      ],
      what: "A customer can take places after the first check. The model uses the totals just before the write to check what fits. It checks the result, the job details and the holds against a fresh read. A refusal must keep the other writer's changes.",
    },
    {
      code: [
        {
          path: "src/shared/db/attendees/atomic-update.ts",
          symbol: "isUnchangedLine",
        },
      ],
      rules: ["PreserveOnlyCommits"],
      title: "An unchanged line can still commit",
      values: [
        { name: "listing active", value: "FALSE" },
        {
          name: "edit",
          value: "Preserve the same line with the same quantity.",
        },
        { name: "committed", value: "TRUE" },
      ],
      what: "A preserve asks for no extra place. The listing can be inactive. The edit must still commit, because it only keeps what the attendee already holds.",
    },
    {
      code: [
        {
          path: "scripts/verify-models/attendee-capacity.ts",
          symbol: "attendeeCapacityModelData",
        },
      ],
      rules: ["BatchStep", "Next", "Safety"],
      title: "A refused batch changes nothing",
      values: [
        {
          name: "accepted fact",
          value: "The snapshot takes the observed totals and line count.",
        },
        {
          name: "refused fact",
          value: "The snapshot keeps every current value.",
        },
      ],
      what: "The step selects any prepared batch fact. An accepted fact replaces the snapshot with its observed totals. A refused fact leaves the snapshot unchanged. The next-state relation also permits a step that changes nothing, so the model does not require an edit to occur.",
    },
  ],
  title: "Edit a ticket or service event without losing places or a later save",
};
/* jscpd:ignore-end */
