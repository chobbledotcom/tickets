// effects: pure
import { once } from "#fp";
import { createBaseLiquidEngine } from "#shared/liquid-engine.ts";

const getEngine = once(createBaseLiquidEngine);
const FIRST_FILTER_IS_DATE_RE = /^[^|]*\|\s*date\b/;

const filterContextValue = (expression: string, rawValue: unknown): unknown => {
  if (
    typeof rawValue !== "string" ||
    !FIRST_FILTER_IS_DATE_RE.test(expression)
  ) {
    return rawValue;
  }
  const date = new Date(rawValue);
  return Number.isNaN(date.getTime()) ? rawValue : date;
};

/** Render a raw value through its saved Liquid expression. A valid date string
 * becomes a Date only when `date` is the first filter in the chain. */
export const renderFilteredValue = (
  expression: string,
  rawValue: unknown,
  key: string,
): string =>
  getEngine()
    .parseAndRenderSync(`{{ ${expression} }}`, {
      [key]: filterContextValue(expression, rawValue),
    })
    .trim();
