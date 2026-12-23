import type { LifecycleFacts } from "#scripts/verify-models/models/subscription-lifecycle/facts.ts";

type Inputs = Pick<
  LifecycleFacts["moves"][number],
  "command" | "paid" | "provider" | "recorded" | "reply" | "stored"
>;

const expectedOutcome = ({ command, reply }: Inputs, live: boolean) => {
  if (command === "check") return "returned";
  if (!live) return "ended";
  if (reply === "subscription-refused") return "not_cancelled";
  return reply === "answers" ? "cancelled" : "behind";
};

export const expectedMove = (fact: Inputs) => {
  const ended = ["canceled", "incomplete_expired"];
  const live = !ended.includes(fact.stored);
  const cancel = fact.command === "cancel";
  const answered = live && fact.reply !== "subscription-refused";
  const accepted = cancel && answered && !ended.includes(fact.provider);
  const committed = live && fact.reply === "answers";
  const providerAfter = accepted ? "canceled" : fact.provider;
  return {
    cancels: Number(cancel && live),
    invoiceReads: Number(answered),
    otherLegs: 0,
    outcome: expectedOutcome(fact, live),
    providerAfter,
    reads: Number(live && !accepted),
    recordedAfter: committed ? fact.paid : fact.recorded,
    storedAfter: committed ? providerAfter : fact.stored,
  };
};
