import { lazyRef } from "#fp";
import type { SnapshotProgress } from "#scripts/database-snapshot-lib.ts";
import { formatMs } from "#shared/format-units.ts";

const CLEAR_LINE = "\r\x1b[2K";
const UPDATE_INTERVAL_MS = 1_000;

export interface SnapshotOutputOptions {
  terminal: boolean;
  write: (text: string) => void;
}

export interface SnapshotProgressOutput {
  report(message: SnapshotProgress): void;
  stop(): void;
}

export const createSnapshotProgressOutput = ({
  terminal,
  write,
}: SnapshotOutputOptions): SnapshotProgressOutput => {
  if (!terminal) {
    return {
      report: (message) => write(`${message}\n`),
      stop: () => {},
    };
  }

  const [getFinish, setFinish] = lazyRef<(() => void) | null>(() => null);

  const startProgress = (message: SnapshotProgress): (() => void) => {
    const startedAt = Date.now();
    const [getRenderedLine, setRenderedLine] = lazyRef(() => "");
    const render = (): void => {
      const elapsed = Date.now() - startedAt;
      const line =
        elapsed < UPDATE_INTERVAL_MS
          ? message
          : `${message} (${formatMs(elapsed)})`;
      if (line === getRenderedLine()) return;
      setRenderedLine(line);
      write(`${CLEAR_LINE}${line}`);
    };
    render();
    const timer = setInterval(render, UPDATE_INTERVAL_MS);
    return () => {
      clearInterval(timer);
      render();
      write("\n");
    };
  };

  return {
    report: (message) => {
      const current = getFinish();
      if (current !== null) current();
      setFinish(startProgress(message));
    },
    stop: () => {
      const finish = getFinish();
      if (finish === null) return;
      finish();
      setFinish(null);
    },
  };
};
