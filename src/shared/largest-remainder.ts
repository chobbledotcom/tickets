// effects: pure
import { requireValue } from "#shared/required-value.ts";

type LargestRemainderOptions = {
  canReceive?: ((index: number) => boolean) | undefined;
  tieBreaker?: ((index: number) => number) | undefined;
};

type LargestRemainderAllocationOptions = {
  canReceive?: (index: number, floor: number) => boolean;
  tieBreaker?: (index: number) => number;
};

const sumNumbers = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0);

const largestRemainderIndexes = (
  shares: readonly number[],
  count: number,
  options: LargestRemainderOptions = {},
): Set<number> => {
  const canReceive = options.canReceive ?? (() => true);
  const tieBreaker = options.tieBreaker ?? ((index: number) => index);
  const candidates = shares
    .map((share, index) => ({
      index,
      remainder: share - Math.floor(share),
      tieBreaker: tieBreaker(index),
    }))
    .filter(({ index }) => canReceive(index));
  const sorted = candidates.toSorted(
    (a, b) => b.remainder - a.remainder || a.tieBreaker - b.tieBreaker,
  );
  return new Set(sorted.slice(0, count).map(({ index }) => index));
};

export const largestRemainderAllocation = (
  weights: readonly number[],
  amount: number,
  options: LargestRemainderAllocationOptions = {},
): number[] => {
  const total = sumNumbers(weights);
  if (amount <= 0 || total <= 0) return weights.map(() => 0);
  const shares = weights.map((weight) => (amount * weight) / total);
  const floors = shares.map((share) => Math.floor(share));
  const leftover = amount - sumNumbers(floors);
  const { canReceive } = options;
  const indexOptions: LargestRemainderOptions = {
    canReceive: canReceive
      ? (index) =>
          canReceive(index, requireValue(floors[index], "Missing floor value"))
      : undefined,
    tieBreaker: options.tieBreaker,
  };
  const bumped = largestRemainderIndexes(shares, leftover, indexOptions);
  return floors.map((value, index) => value + (bumped.has(index) ? 1 : 0));
};
