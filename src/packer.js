const fs = require("fs");
const path = require("path");
const packlist = require("npm-packlist");
const normalizeBin = require("npm-normalize-package-bin");
const tar = require("tar");
const { readPackageJson } = require("./read-package-json");

// Same as `npm pack`: the tar options come from pacote (lib/util/tar-create-options.js)
// and the file list from npm-packlist. Done in process so the runner does not need npm.
// src/__tests__/parity.test.js compares the output with `npm pack` byte for byte.
const MTIME = new Date("1985-10-26T08:15:00.000Z");

// `packageJson` replaces the content of package.json in the tarball only.
// The file on disk is not changed.
async function packFolder(folderPath, { packageJson } = {}) {
  const root = path.resolve(folderPath);
  if (!fs.existsSync(root) || !fs.lstatSync(root).isDirectory()) {
    throw new Error(`package_folder '${folderPath}' not found or is not a directory.`);
  }

  const pkg = normalizeBin(readPackageJson(path.join(root, "package.json")));
  const replacement = packageJson === undefined ? undefined : Buffer.from(packageJson);
  const bundled = pkg.bundleDependencies || pkg.bundledDependencies;
  if (bundled === true || bundled?.length) {
    throw new Error("'bundleDependencies' in package.json is not supported.");
  }

  const tree = { path: root, package: pkg, isProjectRoot: true, edgesOut: new Map() };
  const files = await packlist(tree, { path: root });
  const bins = new Set(Object.values(pkg.bin || {}).map((bin) => path.join(root, bin)));

  const stream = tar.create(
    {
      cwd: root,
      prefix: "package/",
      portable: true,
      // Without this tar only warns about a file it cannot read, and leaves it out.
      strict: true,
      gzip: { level: 9 },
      mtime: MTIME,
      // npm makes bin files executable. tar 8 gives `filter` a copy of stat,
      // so the mode has to be changed here.
      onWriteEntry: (entry) => {
        if (bins.has(path.join(root, entry.path))) entry.mode |= 0o111;
        if (replacement && entry.path === "package.json") {
          entry.body = replacement;
          entry.size = replacement.length;
        }
      },
    },
    // tar reads a leading "@" as "add the entries of this archive".
    files.map((file) => (file.startsWith("@") ? `./${file}` : file)),
  );

  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

module.exports = { packFolder };
