import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { collectItemsAsync } from "#scripts/fp.ts";
import { readStream } from "#scripts/stream-lines.ts";

const streamOf = (...chunks: string[]): ReadableStream<Uint8Array> => {
  const encoder = new TextEncoder();
  return ReadableStream.from(chunks.map((chunk) => encoder.encode(chunk)));
};

describe("readStream", () => {
  it("returns the full text and delivers each line, flushing the tail", async () => {
    const lines: string[] = [];
    const text = await readStream(streamOf("a\nb", "c\nd"), (line) =>
      lines.push(line),
    );

    expect(text).toBe("a\nbc\nd");
    // "b" and "c" arrive in separate chunks but belong to one line.
    expect(lines).toEqual(["a", "bc", "d"]);
  });

  it("joins a character split across two chunks", async () => {
    const pound = new TextEncoder().encode("£");
    const stream = ReadableStream.from([
      pound.slice(0, 1),
      pound.slice(1),
    ]) as ReadableStream<Uint8Array>;

    expect(await readStream(stream)).toBe("£");
  });

  it("accumulates text without a line callback", async () => {
    const text = await readStream(streamOf("hello ", "world"));
    expect(text).toBe("hello world");
  });

  it("does not emit a trailing empty line when input ends in a newline", async () => {
    const lines: string[] = [];
    await readStream(streamOf("x\n"), (line) => lines.push(line));
    expect(lines).toEqual(["x"]);
  });

  it("does not re-emit stale buffered text when onLine throws", async () => {
    const lineError = new Error("line failed");
    const { items: seen, result: error } = await collectItemsAsync<
      string,
      unknown
    >((emit) =>
      readStream(streamOf("foo", "bar\n"), (line) => {
        emit(line);
        if (line === "foobar") throw lineError;
        throw new Error(`unexpected line: ${line}`);
      }).catch((thrown: unknown) => thrown),
    );

    expect(seen).toEqual(["foobar"]);
    expect(error).toBe(lineError);
  });

  it("does not flush the trailing partial line when an earlier onLine throws", async () => {
    const lineError = new Error("first line failed");
    const { items: seen, result: error } = await collectItemsAsync<
      string,
      unknown
    >((emit) =>
      readStream(streamOf("foo\nbar"), (line) => {
        emit(line);
        if (line === "foo") throw lineError;
        throw new Error(`unexpected trailing line: ${line}`);
      }).catch((thrown: unknown) => thrown),
    );

    expect(seen).toEqual(["foo"]);
    expect(error).toBe(lineError);
  });
});
