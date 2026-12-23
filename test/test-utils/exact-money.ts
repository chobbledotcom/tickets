type Part = {
  eligible: boolean;
  floor: bigint;
  index: number;
  priority: number;
  remainder: bigint;
};

const aheadOf = (other: Part, part: Part): boolean => {
  if (other.remainder !== part.remainder) {
    return other.remainder > part.remainder;
  }
  if (other.priority !== part.priority) return other.priority < part.priority;
  return other.index < part.index;
};

/** A remainder of at least half a unit adds one unit. Inputs are non-negative. */
export const roundedRatio = (numerator: bigint, denominator: bigint): bigint =>
  (2n * numerator + denominator) / (2n * denominator);

/** For whole units and a positive total weight, count how many eligible
 * parts outrank each part. The rank determines the extra penny. */
export const exactShares = (
  weights: readonly number[],
  amount: number,
  caps?: readonly number[],
  priorities?: readonly number[],
): number[] => {
  const total = weights.reduce((n, weight) => n + BigInt(weight), 0n);
  if (total <= 0n || amount < 0) {
    throw new RangeError(
      "Exact shares need a positive total weight and a non-negative amount.",
    );
  }
  const units = BigInt(amount);
  const parts = weights.map((weight, index): Part => {
    const numerator = units * BigInt(weight);
    const floor = numerator / total;
    return {
      eligible: !caps || floor < BigInt(caps[index]!),
      floor,
      index,
      priority: priorities ? priorities[index]! : index,
      remainder: numerator % total,
    };
  });
  const owed = parts.reduce((n, part) => n - part.floor, units);
  return parts.map((part) => {
    const rank = parts.reduce(
      (n, other) => (other.eligible && aheadOf(other, part) ? n + 1n : n),
      0n,
    );
    return Number(part.floor) + Number(part.eligible && rank < owed);
  });
};
