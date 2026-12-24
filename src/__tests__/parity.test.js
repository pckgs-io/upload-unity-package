// packFolder must produce the same tarball as `npm pack`.
// npm is needed to run these tests, not to run the action.
const path = require("path");
const fs = require("fs");
const { execSync } = require("child_process");
const tar = require("tar");
const { packFolder } = require("../packer");
const { makeTmpDir, cleanDir } = require("./helpers");

const pkg = (fields = {}) =>
  JSON.stringify({ name: "com.test.parity", version: "1.0.0", ...fields });

const LONG_NAME = `Runtime/${"n".repeat(120)}.cs`;

// `entries` also records npm's ignore rules, including the surprising ones.
const cases = [
  {
    title: "Unity layout with default ignores",
    files: {
      "package.json": pkg(),
      "README.md": "readme",
      "LICENSE": "license",
      "Runtime.meta": "meta",
      "Runtime/A.cs": "class A {}",
      "Runtime/A.cs.meta": "meta",
      "Editor/E.cs": "class E {}",
      "Samples~/S.cs": "class S {}",
      ".gitignore": "*.log\nLibrary/",
      "build.log": "log",
      "Library/cache": "cache",
      ".git/HEAD": "ref",
      ".npmrc": "",
      "node_modules/lib/index.js": "",
    },
    entries: [
      "Editor/E.cs",
      "LICENSE",
      "README.md",
      "Runtime.meta",
      "Runtime/A.cs",
      "Runtime/A.cs.meta",
      "Samples~/S.cs",
      "package.json",
    ],
  },
  {
    // The root .gitignore does not apply inside "files"; a nested one does.
    title: "files, main and bin fields",
    files: {
      "package.json": pkg({ files: ["Runtime"], main: "main.js", bin: "./cli.js" }),
      "main.js": "main",
      "cli.js": "cli",
      "other.txt": "other",
      "Runtime/A.cs": "class A {}",
      "Runtime/a.log": "log",
      "Runtime/.gitignore": "*.log",
      ".gitignore": "*.cs",
    },
    entries: ["Runtime/A.cs", "cli.js", "main.js", "package.json"],
  },
  {
    title: ".npmignore replaces .gitignore",
    files: {
      "package.json": pkg(),
      ".gitignore": "*.log",
      ".npmignore": "secret.txt",
      "kept.log": "log",
      "secret.txt": "secret",
      "Runtime/b.txt": "b",
      "Runtime/.npmignore": "b.txt",
    },
    entries: ["kept.log", "package.json"],
  },
  {
    title: ".gitignore pattern syntax, nested files and CRLF line endings",
    files: {
      "package.json": pkg(),
      ".gitignore": [
        "# comment",
        "*.tmp",
        "!keep.tmp",
        "/root-only.txt",
        "**/cache",
        "Temp/",
        "Assets/**/*.bak",
      ].join("\r\n"),
      "a.tmp": "",
      "keep.tmp": "",
      "root-only.txt": "",
      "Runtime/root-only.txt": "",
      "Runtime/cache/x": "",
      "Temp/x": "",
      "Runtime/Temp": "a file, so the Temp/ rule does not match",
      "Assets/a/b/c.bak": "",
      "other/c.bak": "",
      "Editor/.gitignore": "local.cs\n!from-parent.tmp",
      "Editor/local.cs": "",
      "Editor/from-parent.tmp": "",
      "Runtime/local.cs": "",
    },
    entries: [
      "Editor/from-parent.tmp",
      "Runtime/Temp",
      "Runtime/local.cs",
      "Runtime/root-only.txt",
      "keep.tmp",
      "other/c.bak",
      "package.json",
    ],
  },
  {
    title: "files that npm always leaves out",
    files: {
      "package.json": pkg(),
      ".git/config": "",
      ".svn/entries": "",
      ".hg/store": "",
      "Runtime/.git/HEAD": "",
      "Submodule/.git": "gitdir: ../.git/modules/x",
      ".DS_Store": "",
      "Runtime/.DS_Store": "",
      "._resource": "",
      "file.orig": "",
      ".file.swp": "",
      "npm-debug.log": "",
      ".npmrc": "",
      "package-lock.json": "{}",
      "yarn.lock": "",
      "node_modules/lib/index.js": "",
      ".github/workflows/ci.yml": "",
      ".editorconfig": "",
    },
    entries: [".editorconfig", ".github/workflows/ci.yml", "package.json"],
  },
  {
    title: ".npmignore cannot drop package.json, README or LICENSE",
    files: {
      "package.json": pkg(),
      "README.md": "",
      "LICENSE": "",
      "CHANGELOG.md": "",
      ".npmignore": "package.json\nREADME.md\nLICENSE\nCHANGELOG.md\nTests/\n!Tests/keep.cs",
      "Tests/drop.cs": "",
      "Tests/keep.cs": "",
      "Tests.meta": "",
    },
    // "!Tests/keep.cs" brings back the whole folder, drop.cs included.
    entries: [
      "LICENSE",
      "README.md",
      "Tests.meta",
      "Tests/drop.cs",
      "Tests/keep.cs",
      "package.json",
    ],
  },
  {
    title: "unusual file names",
    files: {
      "package.json": pkg(),
      "@scope/file.txt": "at",
      "türkçe ğ.cs": "utf-8",
      [LONG_NAME]: "long",
    },
    entries: ["@scope/file.txt", LONG_NAME, "package.json", "türkçe ğ.cs"],
  },
  {
    title: "a parent .gitignore does not apply to a package in a subfolder",
    subfolder: "packages/unity",
    files: {
      ".gitignore": "*.log",
      "packages/unity/package.json": pkg(),
      "packages/unity/build.log": "log",
    },
    entries: ["build.log", "package.json"],
  },
];

function writeFiles(dir, files) {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
}

function npmPack(folder, destination) {
  execSync(`npm pack --ignore-scripts --pack-destination "${destination}"`, {
    cwd: folder,
    stdio: "pipe",
  });
  const [tarball] = fs.readdirSync(destination);
  return fs.readFileSync(path.join(destination, tarball));
}

async function describeEntries(buffer, workDir) {
  const file = path.join(workDir, "list.tgz");
  fs.writeFileSync(file, buffer);
  const entries = [];
  await tar.list({
    file,
    onReadEntry: (e) =>
      entries.push({ path: e.path, mode: e.mode.toString(8), size: e.size }),
  });
  return entries;
}

describe("packFolder matches npm pack", () => {
  jest.setTimeout(60000);

  let workDir;

  beforeEach(() => {
    workDir = makeTmpDir();
  });

  afterEach(() => {
    cleanDir(workDir);
  });

  it.each(cases)("$title", async ({ files, entries, subfolder = "" }) => {
    const source = path.join(workDir, "source");
    const destination = path.join(workDir, "npm");
    writeFiles(source, files);
    fs.mkdirSync(destination);
    const folder = path.join(source, subfolder);

    const actual = await packFolder(folder);
    const expected = npmPack(folder, destination);

    const actualEntries = await describeEntries(actual, workDir);
    expect(actualEntries).toEqual(await describeEntries(expected, workDir));
    expect(actualEntries.map((e) => e.path).sort()).toEqual(
      entries.map((e) => `package/${e}`).sort(),
    );
    expect(actual.equals(expected)).toBe(true);
  });
});

describe("packFolder limits", () => {
  let tmpDir;

  beforeEach(() => {
    tmpDir = makeTmpDir();
  });

  afterEach(() => {
    cleanDir(tmpDir);
  });

  it("rejects bundleDependencies instead of leaving them out silently", async () => {
    writeFiles(tmpDir, { "package.json": pkg({ bundleDependencies: ["lib"] }) });

    await expect(packFolder(tmpDir)).rejects.toThrow("bundleDependencies");
  });
});
