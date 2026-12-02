// effects: pure
/** The highest star rating. The lowest is 1. */
export const MAX_RATING = 5;

/** True when the number is a whole star rating from 1 to the highest. */
export const isRating = (value: number): boolean =>
  Number.isInteger(value) && value >= 1 && value <= MAX_RATING;
