const WORKFLOW_DIR = ".github/workflows";

export type YamlFile = { path: string; text: string };

export const yamlFile = (path: string): YamlFile => ({
  path,
  text: Deno.readTextFileSync(path),
});

export const workflowFiles = (): YamlFile[] =>
  [...Deno.readDirSync(WORKFLOW_DIR)]
    .filter((entry) => /\.ya?ml$/.test(entry.name))
    .map((entry) => yamlFile(`${WORKFLOW_DIR}/${entry.name}`))
    .toSorted((a, b) => a.path.localeCompare(b.path));

const isComment = (line: string): boolean => line.trim().startsWith("#");

export const codeLines = (text: string): string[] =>
  text.split("\n").filter((line) => !isComment(line));

/** The text of each job, which starts at a key two spaces under `jobs:`. */
export const jobBlocks = (text: string): string[] => {
  const jobs = codeLines(text)
    .join("\n")
    .split(/^jobs:\n/m)[1];
  if (jobs === undefined) throw new Error("The workflow declares no jobs");
  return jobs.split(/^ {2}(?=[\w-]+:)/m).filter((block) => block !== "");
};

export const jobName = (job: string): string => job.slice(0, job.indexOf(":"));

/** Code lines of `files` that match `pattern`, formatted as "path: line". */
export const matchingLines =
  (pattern: RegExp) =>
  (files: readonly YamlFile[]): string[] =>
    files.flatMap(({ path, text }) =>
      codeLines(text)
        .filter((line) => pattern.test(line))
        .map((line) => `${path}: ${line.trim()}`),
    );
