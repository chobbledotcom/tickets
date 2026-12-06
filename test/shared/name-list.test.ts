import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { nameList } from "#shared/name-list.ts";

describe("nameList", () => {
  it("one name stands alone", () => {
    expect(nameList(["Hall"])).toBe("Hall");
  });

  it("two names join with 'and'", () => {
    expect(nameList(["Hall", "Boat"])).toBe("Hall and Boat");
  });

  it("three names read as a sentence list", () => {
    expect(nameList(["Hall", "Boat", "Marquee"])).toBe(
      "Hall, Boat, and Marquee",
    );
  });

  it("no names gives an empty phrase", () => {
    expect(nameList([])).toBe("");
  });
});
