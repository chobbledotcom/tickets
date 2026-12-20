import { expect } from "@std/expect";
import { expectRedirect, expectSeeOther } from "#test-utils/assertions.ts";

const localTarget = (location: string): URL => {
  const target = new URL(location, "http://localhost");
  expect(target.origin).toBe("http://localhost");
  return target;
};

export const landedAt = (response: Response): URL =>
  localTarget(expectSeeOther(response));

/** Assert a 302 to the login flow that carries `returnPath` — the page the
 *  visitor asked for, which a successful login returns to. */
export const expectLoginRedirectWithReturn =
  (returnPath: string) =>
  (response: Response): void => {
    const landed = localTarget(expectRedirect(response));
    expect(landed.pathname).toBe("/admin");
    expect(landed.searchParams.get("return_url")).toBe(returnPath);
  };
