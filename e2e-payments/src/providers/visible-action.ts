import type { Locator } from "playwright";

export interface VisibleLocator {
  first(): this;
  isVisible(options?: { timeout?: number }): Promise<boolean>;
}

export interface VisibleRoot<TLocator extends VisibleLocator = VisibleLocator> {
  locator(selector: string): TLocator;
}

export type VisibleAction<T, TLocator extends VisibleLocator = Locator> = (
  locator: TLocator,
  selector: string,
) => Promise<T>;

export type VisibleAttempt<T> =
  | { matched: true; value: T }
  | { matched: false };

/** Try selectors in order. A hosted control that detaches or rejects an action
 * is not ready yet, so the caller can poll this root again. */
export const tryFirstVisibleIn = async <
  T,
  TLocator extends VisibleLocator = Locator,
>(
  root: VisibleRoot<TLocator>,
  selectors: string[],
  act: VisibleAction<T, TLocator>,
): Promise<VisibleAttempt<T>> => {
  for (const selector of selectors) {
    const locator = root.locator(selector).first();
    try {
      if (await locator.isVisible({ timeout: 250 })) {
        return { matched: true, value: await act(locator, selector) };
      }
    } catch {
      // The selector or hosted control is not ready in this root yet.
    }
  }
  return { matched: false };
};
