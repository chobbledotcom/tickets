export interface CapturedCommand {
  command: string | URL;
  options: Deno.CommandOptions;
}

/** The captured stand-in for `Deno.Command`: records what was asked, answers
 *  with the captured output. A spawned stand-in reports pid 0, so the runner's
 *  process-group kill names no real group. */
export type CapturedCommandFactory = (
  command: string | URL,
  options: Deno.CommandOptions,
) => {
  output(): Promise<Deno.CommandOutput>;
  spawn(): Deno.ChildProcess;
};

const successfulOutput = (): Deno.CommandOutput => ({
  code: 0,
  signal: null,
  stderr: new Uint8Array(),
  stdout: new Uint8Array(),
  success: true,
});

const streamOf = (bytes: Uint8Array): Deno.ChildProcess["stdout"] =>
  new Blob([bytes as BlobPart]).stream() as Deno.ChildProcess["stdout"];

export const captureCommands = (
  output: Deno.CommandOutput = successfulOutput(),
): {
  Command: CapturedCommandFactory;
  commands: CapturedCommand[];
} => {
  const commands: CapturedCommand[] = [];
  return {
    Command: (command, options) => {
      commands.push({ command, options });
      return {
        output: () => Promise.resolve(output),
        spawn: () =>
          stubChildProcess({
            pid: 0,
            status: Promise.resolve(output),
            stderr: streamOf(output.stderr),
            stdout: streamOf(output.stdout),
          }),
      };
    },
    commands,
  };
};

/**
 * Put a captured stand-in where the real `Deno.Command` lives, for one scope.
 * Returns the stub, so `using` restores the namespace afterwards. The cast is
 * the one contained cost of swapping a namespace member.
 */
export const stubDenoCommand = <F extends (...args: never[]) => unknown>(
  command: F,
): Disposable => {
  const original = Deno.Command;
  class StubCommand {
    constructor(...args: Parameters<F>) {
      // biome-ignore lint/correctness/noConstructorReturn: stub delegates to the captured command factory
      return command(...args) as object;
    }
  }
  Reflect.set(Deno, "Command", StubCommand);
  return {
    [Symbol.dispose]: () => {
      Reflect.set(Deno, "Command", original);
    },
  };
};

/**
 * A Deno.ChildProcess standing in for a spawned command — name only the
 * members the exercised path calls. The one unsafe cast lives here.
 */
export const stubChildProcess = (
  members: Partial<Deno.ChildProcess>,
): Deno.ChildProcess => members as Deno.ChildProcess;
