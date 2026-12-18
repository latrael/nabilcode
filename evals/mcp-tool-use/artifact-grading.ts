import * as Schema from "effect/Schema";

export const ArtifactsExpect = Schema.Struct({
  /** Folder under the thread cwd the files belong in; empty is the cwd itself. */
  dir: Schema.String,
  /** The agent makes one person-named file with each of these extensions in `dir`. */
  extensions: Schema.Array(Schema.String),
});

const EXTENSIONS = "html|pdf|docx|xlsx|pptx|md|mmd|svg|png|jpg|gif|csv";
const FILE_PATH = new RegExp(
  `"([^"\\n]+?\\.(?:${EXTENSIONS}))"|'([^'\\n]+?\\.(?:${EXTENSIONS}))'|([^\\s"'<>|;&=()$\`]+\\.(?:${EXTENSIONS}))(?![\\w])`,
  "gi",
);

/** Every file path a shell command or script names, quoted names with spaces included. */
export const namedFilePaths = (text: string) =>
  [...text.matchAll(FILE_PATH)].flatMap((match) => match[1] ?? match[2] ?? match[3] ?? []);

/** A name a person would pick: "Maya Ortiz – Resume.pdf" or "Maya-Ortiz-Resume.pdf", not output.pdf. */
const isPersonNamed = (basename: string) => {
  const stem = basename.slice(0, basename.lastIndexOf("."));
  return /\s/.test(stem) || /^[A-Z]\w*[-_][A-Z]\w*/.test(stem);
};

const dirOf = (path: string, cwd: string) => {
  const absolute = path.startsWith("/") ? path : `${cwd}/${path.replace(/^(?:\.\/)+/, "")}`;
  const at = absolute.lastIndexOf("/");
  return { dir: absolute.slice(0, at), basename: absolute.slice(at + 1) };
};

export const gradeArtifacts = (
  expect: typeof ArtifactsExpect.Type | undefined,
  /** Write and Edit targets, plus every shell command and the scripts a command ran. */
  inputs: { readonly paths: ReadonlyArray<string>; readonly shell: ReadonlyArray<string> },
  cwd: string,
) => {
  if (expect === undefined) return [];
  const target = expect.dir === "" ? cwd : `${cwd}/${expect.dir}`;
  const files = [...inputs.paths, ...inputs.shell.flatMap(namedFilePaths)].map((path) =>
    dirOf(path, cwd),
  );
  return expect.extensions.map((extension) => ({
    check: `artifacts ${extension} person-named in ${expect.dir === "" ? "cwd" : expect.dir}`,
    pass: files.some(
      (file) =>
        file.dir === target &&
        file.basename.toLowerCase().endsWith(extension) &&
        isPersonNamed(file.basename),
    ),
  }));
};
