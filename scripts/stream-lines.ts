import { stateCell } from "#scripts/fp.ts";
import { streamChunks } from "#shared/stream-chunks.ts";

type StreamState = {
  readonly buffered: string;
  readonly text: string;
};

/**
 * Read a byte stream to completion, decoding as UTF-8 and returning the full
 * text. When `onLine` is supplied, each newline-terminated line is delivered as
 * it arrives (with the trailing partial line flushed at the end), so callers can
 * render live progress while still receiving the accumulated text.
 */
export const readStream = async (
  stream: ReadableStream<Uint8Array>,
  onLine?: (line: string) => void,
): Promise<string> => {
  const decoder = new TextDecoder();
  const state = stateCell<StreamState>({ buffered: "", text: "" });

  const flush = (chunk: string, final: boolean): void => {
    const current = state.get();
    const text = current.text + chunk;
    if (!onLine) {
      state.write({ buffered: current.buffered, text });
      return;
    }
    const buffered = current.buffered + chunk;
    if (final) {
      state.write({ buffered: "", text });
      if (buffered) onLine(buffered);
      return;
    }
    const lines = buffered.split(/\r?\n/);
    // `split` always yields at least one element, so the last entry exists.
    const remaining = lines.at(-1)!;
    state.write({ buffered: remaining, text });
    for (const line of lines.slice(0, -1)) onLine(line);
  };

  try {
    for await (const value of streamChunks(stream)) {
      flush(decoder.decode(value, { stream: true }), false);
    }
  } finally {
    flush(decoder.decode(), true);
  }

  return state.get().text;
};
