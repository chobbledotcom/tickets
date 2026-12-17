import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { memoizeLast, remembered } from "#shared/remembered.ts";

describe("remembered", () => {
  it("answers each input once and repeats its first answer", () => {
    let callCount = 0;
    const double = remembered((input: number) => {
      callCount++;
      return input * 2;
    });

    expect(double(3)).toBe(6);
    expect(double(3)).toBe(6);
    expect(double(4)).toBe(8);
    expect(callCount).toBe(2);
  });

  it("keeps an undefined answer, so the same input costs one computation", () => {
    let callCount = 0;
    const classify = remembered((input: string) => {
      callCount++;
      return input === "unknown" ? undefined : input;
    });

    expect(classify("unknown")).toBe(undefined);
    expect(classify("unknown")).toBe(undefined);
    expect(callCount).toBe(1);
    expect(classify("known")).toBe("known");
    expect(callCount).toBe(2);
  });

  it("distinguishes equal-length string inputs", () => {
    const upper = remembered((input: string) => input.toUpperCase());

    expect(upper("ab")).toBe("AB");
    expect(upper("ba")).toBe("BA");
  });
});

describe("memoizeLast", () => {
  it("reuses the cached value while the input stays the same and recomputes on change", () => {
    let calls = 0;
    const format = memoizeLast((code: string) => {
      calls++;
      return `${code}#${calls}`;
    });

    expect(format("GBP")).toBe("GBP#1");
    expect(format("GBP")).toBe("GBP#1");
    expect(format("USD")).toBe("USD#2");
    expect(format("GBP")).toBe("GBP#3");
    expect(calls).toBe(3);
  });
});
