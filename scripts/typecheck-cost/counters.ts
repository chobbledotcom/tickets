import * as v from "valibot";
import { stateCell } from "#scripts/fp.ts";
import { streamChunks } from "#shared/stream-chunks.ts";
import { PositiveIntSchema } from "#shared/validation/number.ts";
import { parseOrNull } from "#shared/validation/parse.ts";

const CountersSchema = v.object({
  Files: PositiveIntSchema,
  Instantiations: PositiveIntSchema,
  Symbols: PositiveIntSchema,
  Types: PositiveIntSchema,
});

export type Counters = v.InferOutput<typeof CountersSchema>;
export const counterNames = v.keyof(CountersSchema).options;

interface Scan {
  readonly phase: "waiting" | "reading" | "finished" | "invalid";
  readonly values: Partial<Record<keyof Counters, string>>;
}

const invalid: Scan = { phase: "invalid", values: {} };

const readLine = (scan: Scan, line: string): Scan => {
  if (/^DEBUG RS - deno::type_checker:\d+ - Already type checked /.test(line)) {
    return invalid;
  }
  if (
    /^DEBUG RS - deno::type_checker:\d+ - Compilation statistics:\r?$/.test(
      line,
    )
  ) {
    return scan.phase === "waiting"
      ? { phase: "reading", values: {} }
      : invalid;
  }
  if (scan.phase !== "reading") return scan;
  if (!line.startsWith("  ")) return { ...scan, phase: "finished" };
  const name = counterNames.find((key) => line.startsWith(`  ${key}:`));
  if (!name) return scan;
  if (name in scan.values) return invalid;
  const value = line.slice(name.length + 3).trim();
  return { ...scan, values: { ...scan.values, [name]: value } };
};

/** Drain stderr even on invalid data. Keep only the counters and the unfinished line. */
export const readCounters = async (
  stderr: ReadableStream<Uint8Array>,
): Promise<Counters | null> => {
  const decoder = new TextDecoder();
  const partial = stateCell("");
  const scan = stateCell<Scan>({ phase: "waiting", values: {} });
  for await (const chunk of streamChunks(stderr)) {
    const text = partial.get() + decoder.decode(chunk, { stream: true });
    const end = text.lastIndexOf("\n");
    if (end >= 0) {
      scan.update((current) =>
        text.slice(0, end).split("\n").reduce(readLine, current),
      );
    }
    partial.write(text.slice(end + 1));
  }
  const result = readLine(scan.get(), partial.get() + decoder.decode());
  return parseOrNull(CountersSchema, result.values);
};
