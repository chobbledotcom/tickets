// effects: pure
import { sum, sumOf } from "#fp";

type LargestRemainderAllocationOptions = {
  canReceive?: (index: number, floor: number) => boolean;
  tieBreaker?: (index: number) => number;
};

type Share = {
  floor: number;
  index: number;
  remainder: number | bigint;
  tie: number;
};

const byRemainder = (a: Share, b: Share): number => {
  if (a.remainder === b.remainder) return a.tie - b.tie;
  return a.remainder > b.remainder ? -1 : 1;
};

// BigInt division gives the floor for non-negative weights.
const wholeWeight = (weight: number): boolean =>
  Number.isInteger(weight) && weight >= 0;

/** All shares have the same denominator. Compare whole-unit remainders
 * before division can round equal fractions in different ways. */
const sharesFor = (
  weights: readonly number[],
  amount: number,
  tieBreaker: (index: number) => number,
): Share[] => {
  if (Number.isInteger(amount) && weights.every(wholeWeight)) {
    const total = weights.reduce((n, weight) => n + BigInt(weight), 0n);
    if (total <= 0n) return [];
    const units = BigInt(amount);
    return weights.map((weight, index) => {
      const product = units * BigInt(weight);
      return {
        floor: Number(product / total),
        index,
        remainder: product % total,
        tie: tieBreaker(index),
      };
    });
  }

  const total = sum(weights);
  if (total <= 0) return [];
  return weights.map((weight, index) => {
    const share = (amount * weight) / total;
    const floor = Math.floor(share);
    return { floor, index, remainder: share - floor, tie: tieBreaker(index) };
  });
};

export const largestRemainderAllocation = (
  weights: readonly number[],
  amount: number,
  {
    canReceive = () => true,
    tieBreaker = (index) => index,
  }: LargestRemainderAllocationOptions = {},
): number[] => {
  const shares = amount > 0 ? sharesFor(weights, amount, tieBreaker) : [];
  if (shares.length === 0) return weights.map(() => 0);
  const leftover = amount - sumOf((share: Share) => share.floor)(shares);
  if (leftover === 0) return shares.map((share) => share.floor);
  const eligible = shares.filter(({ index, floor }) =>
    canReceive(index, floor),
  );
  const bumped = new Set(eligible.toSorted(byRemainder).slice(0, leftover));
  return shares.map((share) => share.floor + (bumped.has(share) ? 1 : 0));
};
