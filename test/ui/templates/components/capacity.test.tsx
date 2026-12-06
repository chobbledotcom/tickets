import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  CapacityMeter,
  capacityLevel,
  capacityMeterText,
  GroupCapacityMeter,
} from "#templates/components/capacity.tsx";

describe("capacityLevel", () => {
  it("is calm below 90% of the cap", () => {
    expect(capacityLevel(8, 10)).toEqual({
      nearLimit: false,
      overLimit: false,
      remaining: 2,
    });
  });

  it("warns exactly at 90% of the cap", () => {
    expect(capacityLevel(9, 10)).toEqual({
      nearLimit: true,
      overLimit: false,
      remaining: 1,
    });
  });

  it("warns between 90% and the cap", () => {
    expect(capacityLevel(19, 20)).toEqual({
      nearLimit: true,
      overLimit: false,
      remaining: 1,
    });
  });

  it("is over exactly at the cap", () => {
    expect(capacityLevel(10, 10)).toEqual({
      nearLimit: true,
      overLimit: true,
      remaining: 0,
    });
  });

  it("applies both limits to a cap of one", () => {
    expect(capacityLevel(1, 1)).toEqual({
      nearLimit: true,
      overLimit: true,
      remaining: 0,
    });
  });

  it("reports negative seats left past the cap", () => {
    expect(capacityLevel(12, 10)).toEqual({
      nearLimit: true,
      overLimit: true,
      remaining: -2,
    });
  });

  it("treats a zero cap as no cap at all", () => {
    expect(capacityLevel(100, 0)).toEqual({
      nearLimit: false,
      overLimit: false,
      remaining: -100,
    });
  });
});

describe("capacityMeterText", () => {
  it("formats count, cap, and seats left", () => {
    expect(capacityMeterText(12, 20)).toBe("12 / 20 — 8 remain");
  });

  it("shows an overridden seats-left figure", () => {
    expect(capacityMeterText(12, 10, 0)).toBe("12 / 10 — 0 remain");
  });
});

describe("CapacityMeter", () => {
  it("renders a span with an empty class when calm", () => {
    const html = String(<CapacityMeter count={5} danger={false} max={20} />);
    expect(html).toBe('<span class="">5 / 20 — 15 remain</span>');
  });

  it("renders a danger span when the warning flag is on", () => {
    const html = String(<CapacityMeter count={19} danger={true} max={20} />);
    expect(html).toBe('<span class="danger-text">19 / 20 — 1 remain</span>');
  });

  it("shows an overridden seats-left figure", () => {
    const html = String(
      <CapacityMeter count={12} danger={true} max={10} remaining={0} />,
    );
    expect(html).toBe('<span class="danger-text">12 / 10 — 0 remain</span>');
  });
});

describe("GroupCapacityMeter", () => {
  it("is calm below 90% of the group cap", () => {
    const html = String(<GroupCapacityMeter count={20} max={50} />);
    expect(html).toBe('<span class="">20 / 50 — 30 remain</span>');
  });

  it("warns from 90% of the group cap", () => {
    const html = String(<GroupCapacityMeter count={9} max={10} />);
    expect(html).toBe('<span class="danger-text">9 / 10 — 1 remain</span>');
  });

  it("never shows fewer than zero seats left", () => {
    const html = String(<GroupCapacityMeter count={12} max={10} />);
    expect(html).toBe('<span class="danger-text">12 / 10 — 0 remain</span>');
  });
});
