import { lazyRef } from "#fp";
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
  const [getState, setState] = lazyRef<StreamState>(() => ({
    buffered: "",
    text: "",
  }));

  const flush = (chunk: string, final: boolean): void => {
    const state = getState();
    const text = state.text + chunk;
    if (!onLine) {
      setState({ buffered: state.buffered, text });
      return;
    }
    const buffered = state.buffered + chunk;
    if (final) {
      if (buffered) onLine(buffered);
      setState({ buffered: "", text });
      return;
    }
    const lines = buffered.split(/\r?\n/);
    // `split` always yields at least one element, so the last entry exists.
    const remaining = lines.at(-1)!;
    for (const line of lines.slice(0, -1)) onLine(line);
    setState({ buffered: remaining, text });
  };

  try {
    for await (const value of streamChunks(stream)) {
      flush(decoder.decode(value, { stream: true }), false);
    }
  } finally {
    flush(decoder.decode(), true);
  }

  return getState().text;
};
