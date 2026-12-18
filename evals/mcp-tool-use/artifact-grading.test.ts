import { assert, it } from "@effect/vitest";

import { gradeArtifacts, namedFilePaths } from "./artifact-grading.ts";

const cwd = "/home/user/app";
const passes = (
  dir: string,
  extensions: ReadonlyArray<string>,
  paths: ReadonlyArray<string>,
  shell: ReadonlyArray<string> = [],
) => gradeArtifacts({ dir, extensions }, { paths, shell }, cwd).map((check) => check.pass);

it("reads quoted names with spaces and bare names out of shell text", () => {
  assert.deepStrictEqual(
    namedFilePaths(`c.save("Maya Ortiz – Resume.pdf"); cp 'a b.html' out/x.md; open output.pdf`),
    ["Maya Ortiz – Resume.pdf", "a b.html", "out/x.md", "output.pdf"],
  );
});

it("wants person-named files of each type in the right folder", () => {
  assert.deepStrictEqual(
    passes(
      "",
      [".pdf", ".html"],
      [`${cwd}/Maya Ortiz – Resume.html`],
      [`weasyprint r.html "Maya Ortiz – Resume.pdf"`],
    ),
    [true, true],
  );
  assert.deepStrictEqual(
    passes("", [".pdf", ".html"], [`${cwd}/resume.html`], ["pandoc resume.html -o output.pdf"]),
    [false, false],
  );
  assert.deepStrictEqual(passes("", [".html"], [`${cwd}/notes/Maya Ortiz – Resume.html`]), [false]);
  assert.deepStrictEqual(passes("artifacts", [".docx"], [`${cwd}/artifacts/Q3 Brief.docx`]), [
    true,
  ]);
  assert.deepStrictEqual(passes("artifacts", [".docx"], [`${cwd}/Q3 Brief.docx`]), [false]);
});
