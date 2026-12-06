import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  extractNameFilter,
  rejectReporterWithFilter,
} from "#scripts/name-filter.ts";

describe("extracting --filter from runner arguments", () => {
  it("pulls a separate-value filter out of the arguments", () => {
    const { args, nameFilter } = extractNameFilter([
      "test/shared/dates.test.ts",
      "--filter",
      "formats date",
    ]);

    expect(args).toEqual(["test/shared/dates.test.ts"]);
    expect(nameFilter).toBe("formats date");
  });

  it("pulls an equals-form filter out of the arguments", () => {
    const { args, nameFilter } = extractNameFilter([
      "--filter=/leaf \\d+/",
      "test/",
    ]);

    expect(args).toEqual(["test/"]);
    expect(nameFilter).toBe("/leaf \\d+/");
  });

  it("keeps the last filter when the flag repeats", () => {
    const { nameFilter } = extractNameFilter([
      "--filter",
      "first",
      "--filter=second",
    ]);

    expect(nameFilter).toBe("second");
  });

  it("passes arguments without a filter through", () => {
    const { args, nameFilter } = extractNameFilter(["test/", "--coverage"]);

    expect(args).toEqual(["test/", "--coverage"]);
    expect(nameFilter).toBe(undefined);
  });

  it("fails a filter flag that has no value", () => {
    expect(() => extractNameFilter(["--filter"])).toThrow(
      "--filter needs a name or a /regular-expression/",
    );
  });
});

describe("refusing a custom reporter on a filtered run", () => {
  it("throws when a filter meets a custom reporter", () => {
    expect(() =>
      rejectReporterWithFilter(["test/", "--reporter=dot"], "nothing"),
    ).toThrow(
      "A filtered run cannot use a custom reporter: the runner cannot tell whether any test matched.",
    );
  });

  it("allows a custom reporter without a filter", () => {
    expect(() =>
      rejectReporterWithFilter(["test/", "--reporter=dot"], undefined),
    ).not.toThrow();
  });
});
