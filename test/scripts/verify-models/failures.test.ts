import { type Client, createClient, type InStatement } from "@libsql/client";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { stateCell } from "#scripts/fp.ts";
import { attendeeCapacityModelData } from "#scripts/verify-models/attendee-capacity.ts";

it("capacity proof extraction propagates an unexpected batch error", async () => {
  const client = createClient({ url: ":memory:" });
  const prototype = Object.getPrototypeOf(client);
  client.close();
  const failure = new Error("Unexpected probe failure.");
  using _batch = stub(prototype, "batch", () => Promise.reject(failure));
  await expect(attendeeCapacityModelData()).rejects.toBe(failure);
});

it("capacity proof extraction closes the client when reading stored state fails", async () => {
  const sample = createClient({ url: ":memory:" });
  const prototype = Object.getPrototypeOf(sample);
  sample.close();
  const originalExecute = prototype.execute;
  const failedClients = stateCell<Client[]>([]);
  const failure = new Error("storedAfter failed");
  using _execute = stub(
    prototype,
    "execute",
    function (this: Client, statement: InStatement) {
      const text = typeof statement === "string" ? statement : statement.sql;
      if (text.includes("AS lineCount")) {
        failedClients.update((list) => [...list, this]);
        return Promise.reject(failure);
      }
      return originalExecute.call(this, statement);
    },
  );
  try {
    await expect(attendeeCapacityModelData()).rejects.toBe(failure);
    expect(failedClients.get().length).toBeGreaterThan(0);
    expect(failedClients.get().every((entry) => entry.closed)).toBe(true);
  } finally {
    for (const entry of failedClients.get()) entry.close();
  }
});
