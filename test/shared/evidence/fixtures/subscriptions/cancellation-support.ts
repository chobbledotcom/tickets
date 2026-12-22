import type { ProviderRead } from "#payment/provider-read.ts";

const refusedReads = [
  {
    refusal: { reason: "rejected_request", status: "invalid" },
    suffix: "refused",
  },
  { refusal: { status: "missing" }, suffix: "missing" },
  {
    refusal: { reason: "timeout", status: "unavailable" },
    suffix: "unavailable",
  },
] as const satisfies readonly {
  refusal: ProviderRead<never>;
  suffix: string;
}[];

/** The same invalid, missing, and unavailable outcomes reach both entrypoints. */
export const cancellationRefusalCases = <Flags extends object>(
  prefix: string,
  flags: Flags,
) =>
  refusedReads.map(({ refusal, suffix }) => ({
    ...flags,
    refusal,
    scenario: `${prefix}-${suffix}`,
  }));
