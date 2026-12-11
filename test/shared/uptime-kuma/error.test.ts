import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  formatKumaFailure,
  inputShape,
  UptimeKumaError,
} from "#shared/uptime-kuma/error.ts";

describe("Uptime Kuma errors", () => {
  it("carry a machine-readable kind instead of user copy", () => {
    expect(new UptimeKumaError("connection_failed")).toMatchObject({
      kind: "connection_failed",
      message: "connection_failed",
    });
  });

  it("describes broad runtime shapes without leaking values", () => {
    expect(inputShape(null)).toBe("null");
    expect(inputShape(["secret"])).toBe("array");
    expect(inputShape(0)).toBe("integer");
    expect(inputShape(48.8)).toBe("non-integer");
    expect(inputShape(Number.POSITIVE_INFINITY)).toBe("non-integer");
    expect(inputShape("secret")).toBe("string");
    expect(inputShape(undefined)).toBe("undefined");
  });

  it("formats failures without raw messages from plain errors", () => {
    expect(formatKumaFailure(new Error("Bearer secret-token"))).toBe("error");
    expect(formatKumaFailure(new UptimeKumaError("connection_failed"))).toBe(
      "connection_failed",
    );
    expect(
      formatKumaFailure(
        new UptimeKumaError("invalid_response", "unknown_ack id=7"),
      ),
    ).toBe("invalid_response (unknown_ack id=7)");
  });
});
