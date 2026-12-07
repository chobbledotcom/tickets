/**
 * The command-record write steps: the rule runs first, a domain error answers
 * a refusal or not-found, and a written row is logged.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type { TxScope } from "#db/client.ts";
import { TransactionValidationError } from "#db/transaction-error.ts";
import type {
  DeleteVerdict,
  RecordActor,
  RecordRule,
  RecordWriteFacts,
  WriteVerdict,
} from "#shared/rest/record.ts";
import {
  deleteCommand,
  deleteIfPresent,
  removeRow,
  removeRowOrRefuse,
  resultWrites,
  ruledCommand,
  ruleFromValidator,
} from "#shared/rest/record-command.ts";
import { errorResult, okResult } from "#shared/result.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import type { IdNameInput, IdNameRow } from "#test-utils/rest-fixtures.ts";

const refuseRule = () => errorResult("Rule says no");

type MarkingRule = RecordRule<IdNameInput, IdNameRow>;

/** Run one command with a rule that marks the input name. Expect the command
 *  to write the marked name, and the rule to see the stored row. */
const expectRuledWrite = async (
  id: number,
  command: (
    rule: MarkingRule,
    stored: IdNameRow,
  ) => Promise<WriteVerdict<IdNameRow>>,
): Promise<void> => {
  const seen: (IdNameRow | null)[] = [];
  const stored = { id, name: "Stored" };
  const rule: MarkingRule = (input, row) => {
    seen.push(row);
    return okResult({ name: `${input.name}!` });
  };

  expect(await command(rule, stored)).toEqual({
    kind: "written",
    row: { id, name: "raw!" },
  });
  expect(seen).toEqual([stored]);
};

/** The facts a record hands its result writes, with the steps they record:
 *  each row read with its actor, each rule call, and each activity line. */
const recordFacts = () => {
  const steps = {
    lines: [] as string[],
    loads: [] as [number, RecordActor | undefined][],
    stored: [] as (IdNameRow | null)[],
    txs: [] as (TxScope | undefined)[],
  };
  const facts: RecordWriteFacts<IdNameInput, IdNameRow> = {
    load: (id, actor) => {
      steps.loads.push([id, actor]);
      return Promise.resolve(id === 1 ? { id: 1, name: "Stored" } : null);
    },
    log: (row, verb, tx) => {
      steps.lines.push(`'${row.name}' ${verb}`);
      steps.txs.push(tx);
      return Promise.resolve();
    },
    rule: (input, stored) => {
      steps.stored.push(stored);
      return input.name === "" ? errorResult("Needs a name") : okResult(input);
    },
  };
  return { facts, steps };
};

const ACTOR: RecordActor = {
  session: { adminLevel: "owner", token: "t", userId: 7, wrappedDataKey: null },
};

/** Result writes for one test: a create that writes the input name, no
 *  update, and a delete that lands. A test changes the parts it checks. */
const writesFor = <Error extends string = never>(
  changes: Partial<
    Parameters<typeof resultWrites<IdNameRow, IdNameInput, Error>>[0]
  >,
) =>
  resultWrites<IdNameRow, IdNameInput, Error>({
    create: (input) => Promise.resolve(okResult({ id: 3, name: input.name })),
    message: () => "never",
    remove: removeRow(() => Promise.resolve()),
    transaction: "own",
    ...changes,
  });

describe("the record rule steps", () => {
  it("a validator rule passes the input and hands the stored id", async () => {
    const seen: (number | undefined)[] = [];
    const rule = ruleFromValidator<IdNameInput, IdNameRow>((_input, id) => {
      seen.push(id);
      return Promise.resolve(null);
    });

    expect(await rule({ name: "A" }, { id: 5, name: "Stored" })).toEqual(
      okResult({ name: "A" }),
    );
    expect(await rule({ name: "B" }, null)).toEqual(okResult({ name: "B" }));
    expect(seen).toEqual([5, undefined]);
  });

  it("a validator rule refuses with the validator's message", async () => {
    const rule = ruleFromValidator<IdNameInput, IdNameRow>(() =>
      Promise.resolve("Bad name"),
    );

    expect(await rule({ name: "A" }, null)).toEqual(errorResult("Bad name"));
  });

  it("a ruled command runs on the ruled value and hands the rule the stored row", async () => {
    await expectRuledWrite(1, (rule, stored) =>
      ruledCommand<IdNameRow, IdNameInput>({
        input: { name: "raw" },
        rule,
        run: (value) =>
          Promise.resolve({
            kind: "written",
            row: { id: 1, name: value.name },
          }),
        stored,
      }),
    );
  });

  it("a ruled command answers the rule's refusal without running", async () => {
    const verdict = await ruledCommand<IdNameRow, IdNameInput>({
      input: { name: "raw" },
      rule: refuseRule,
      run: () => Promise.reject(new Error("must not run")),
      stored: null,
    });

    expect(verdict).toEqual({ kind: "refused", message: "Rule says no" });
  });
});

describe("the load and delete steps", () => {
  const load = (id: number) =>
    Promise.resolve(id === 1 ? { id: 1, name: "Stored" } : null);

  it("deletes a present row and skips an absent log", async () => {
    const removed: number[] = [];
    const verdict = await deleteIfPresent(7, {
      destroy: (row: { id: number }) => {
        removed.push(row.id);
        return Promise.resolve();
      },
      load: () => Promise.resolve({ id: 7 }),
    });
    expect(verdict).toEqual({ kind: "deleted" });
    expect(removed).toEqual([7]);
  });

  it("answers not found for an absent row", async () => {
    const verdict = await deleteIfPresent(7, {
      destroy: () => Promise.reject(new Error("must not run")),
      load: () => Promise.resolve(null),
    });
    expect(verdict).toEqual({ kind: "not-found" });
  });

  it("a delete command destroys the row, then logs it", async () => {
    const steps: string[] = [];
    const remove = deleteCommand<IdNameRow>(
      load,
      (row) => {
        steps.push(`destroy ${row.name}`);
        return Promise.resolve();
      },
      (row) => {
        steps.push(`log ${row.name}`);
        return Promise.resolve();
      },
    );

    expect(await remove(1)).toEqual({ kind: "deleted" });
    expect(await remove(2)).toEqual({ kind: "not-found" });
    expect(steps).toEqual(["destroy Stored", "log Stored"]);
  });
});

describe("the result writes of a record", () => {
  const destroyed: string[] = [];
  const writes = resultWrites<IdNameRow, IdNameInput, "gone" | "taken">({
    create: (input) =>
      Promise.resolve(
        input.name === "Taken"
          ? errorResult("taken")
          : okResult({ id: 2, name: input.name }),
      ),
    message: (error) => `That name is ${error}`,
    notFound: "gone",
    remove: removeRow((row) => {
      destroyed.push(row.name);
      return Promise.resolve();
    }),
    transaction: "own",
    update: (id, input) =>
      Promise.resolve(
        input.name === "Gone"
          ? errorResult("gone")
          : okResult({ id, name: input.name }),
      ),
  });

  it("a create runs the rule with no stored row, writes, and logs the row", async () => {
    const { facts, steps } = recordFacts();

    expect(await writes(facts).create({ name: "New" })).toEqual({
      kind: "written",
      row: { id: 2, name: "New" },
    });
    expect(steps.stored).toEqual([null]);
    expect(steps.lines).toEqual(["'New' created"]);
    expect(steps.txs).toEqual([undefined]);
  });

  it("a create answers the rule's refusal and the error's message", async () => {
    const { facts, steps } = recordFacts();
    const commands = writes(facts);

    expect(await commands.create({ name: "" })).toEqual({
      kind: "refused",
      message: "Needs a name",
    });
    expect(await commands.create({ name: "Taken" })).toEqual({
      kind: "refused",
      message: "That name is taken",
    });
    expect(steps.lines).toEqual([]);
  });

  it("an update loads the row with the actor and hands it to the rule", async () => {
    const { facts, steps } = recordFacts();

    expect(
      await writes(facts).update?.(1, { name: "Renamed" }, undefined, ACTOR),
    ).toEqual({ kind: "written", row: { id: 1, name: "Renamed" } });
    expect(steps.loads).toEqual([[1, ACTOR]]);
    expect(steps.stored).toEqual([{ id: 1, name: "Stored" }]);
    expect(steps.lines).toEqual(["'Renamed' updated"]);
  });

  it("an update answers not-found for an absent row and for its error", async () => {
    const { facts, steps } = recordFacts();
    const commands = writes(facts);

    expect(await commands.update?.(9, { name: "Any" })).toEqual({
      kind: "not-found",
    });
    expect(await commands.update?.(1, { name: "Gone" })).toEqual({
      kind: "not-found",
    });
    expect(steps.stored).toEqual([{ id: 1, name: "Stored" }]);
    expect(steps.lines).toEqual([]);
  });

  it("a delete loads the row with the actor, deletes it, and logs it", async () => {
    destroyed.length = 0;
    const { facts, steps } = recordFacts();
    const commands = writes(facts);

    expect(await commands.remove(1, undefined, ACTOR)).toEqual({
      kind: "deleted",
    });
    expect(await commands.remove(9)).toEqual({ kind: "not-found" });
    expect(steps.loads).toEqual([
      [1, ACTOR],
      [9, undefined],
    ]);
    expect(destroyed).toEqual(["Stored"]);
    expect(steps.lines).toEqual(["'Stored' deleted"]);
  });

  it("a record with no update declares none, and a create verb renames its line", async () => {
    const { facts, steps } = recordFacts();
    const commands = writesFor({ createVerb: "uploaded" })(facts);

    expect(Object.keys(commands).sort()).toEqual(["create", "remove"]);
    expect(await commands.create({ name: "Photo" })).toEqual({
      kind: "written",
      row: { id: 3, name: "Photo" },
    });
    expect(steps.lines).toEqual(["'Photo' uploaded"]);
  });

  it("an error with no not-found code answers its message", async () => {
    const { facts } = recordFacts();
    const commands = writesFor<"gone">({
      create: () => Promise.resolve(errorResult("gone")),
      message: (error) => `Refused: ${error}`,
    })(facts);

    expect(await commands.create({ name: "Any" })).toEqual({
      kind: "refused",
      message: "Refused: gone",
    });
  });

  it("a refusable delete hands the input over and answers its message", async () => {
    const { facts, steps } = recordFacts();
    const inputs: unknown[] = [];
    const commands = resultWrites<IdNameRow, IdNameInput, never, DeleteVerdict>(
      {
        create: (input) =>
          Promise.resolve(okResult({ id: 4, name: input.name })),
        message: () => "never",
        remove: removeRowOrRefuse<IdNameRow, "in_use">({
          destroy: (_row, input) => {
            inputs.push(input);
            return Promise.resolve(
              input === 5 ? okResult(undefined) : errorResult("in_use"),
            );
          },
          message: (error) => `Still ${error}`,
        }),
        transaction: "own",
      },
    )(facts);

    expect(await commands.remove(1, 4)).toEqual({
      kind: "refused",
      message: "Still in_use",
    });
    expect(await commands.remove(1, 5)).toEqual({ kind: "deleted" });
    expect(await commands.remove(9, 5)).toEqual({ kind: "not-found" });
    expect(inputs).toEqual([4, 5]);
    expect(steps.lines).toEqual(["'Stored' deleted"]);
  });
});

describeWithEnv("the shared-transaction result writes", { db: true }, () => {
  it("the write and its activity line run in one transaction", async () => {
    const { facts, steps } = recordFacts();
    const writeTxs: TxScope[] = [];
    const commands = writesFor({
      create: (input, tx) => {
        if (tx !== undefined) writeTxs.push(tx);
        return Promise.resolve(okResult({ id: 5, name: input.name }));
      },
      transaction: "shared",
    })(facts);

    expect(await commands.create({ name: "Joined" })).toEqual({
      kind: "written",
      row: { id: 5, name: "Joined" },
    });
    expect(writeTxs).toHaveLength(1);
    expect(steps.txs).toEqual(writeTxs);
  });

  it("a write plan prepares before writing and persists inside the transaction", async () => {
    const { facts, steps } = recordFacts();
    const commands = writesFor({
      create: (input, tx) =>
        Promise.resolve(
          okResult({ id: 8, name: `${input.name}:${tx !== undefined}` }),
        ),
      transaction: "own",
    })(facts);

    expect(
      await commands.create(
        { name: "Refused" },
        { prepare: () => Promise.resolve(errorResult("Plan says no")) },
      ),
    ).toEqual({ kind: "refused", message: "Plan says no" });
    expect(steps.lines).toEqual([]);

    expect(
      await commands.create(
        { name: "Planned" },
        {
          persist: async (tx, id, value) => {
            await facts.log({ id, name: value }, "persisted", tx);
          },
          prepare: () => Promise.resolve(okResult("side")),
        },
      ),
    ).toEqual({ kind: "written", row: { id: 8, name: "Planned:true" } });
    expect(steps.lines).toEqual(["'side' persisted", "'Planned:true' created"]);
  });

  it("a transactional validation error in persist answers as a refusal and other errors rethrow", async () => {
    const { facts, steps } = recordFacts();
    const commands = writesFor({ transaction: "shared" })(facts);

    expect(
      await commands.create(
        { name: "Conflict" },
        {
          persist: () =>
            Promise.reject(new TransactionValidationError("Conflict lost")),
        },
      ),
    ).toEqual({ kind: "refused", message: "Conflict lost" });
    expect(steps.lines).toEqual([]);

    await expect(
      commands.create(
        { name: "Boom" },
        { persist: () => Promise.reject(new Error("Unexpected fault")) },
      ),
    ).rejects.toThrow("Unexpected fault");
  });
});
