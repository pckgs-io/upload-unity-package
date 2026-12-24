// Runs the committed bundle (dist/index.js), which is what the action executes.
// Run `npm run build` first if you changed src/.
const path = require("path");
const fs = require("fs");
const { spawnSync } = require("child_process");
const { packFolder } = require("../packer");
const { makeTmpDir, writePkgJson, cleanDir } = require("./helpers");

const DIST = path.resolve(__dirname, "../../dist/index.js");
const MOCK = path.resolve(__dirname, "fixtures/mock-registry.js");

describe("dist bundle", () => {
  jest.setTimeout(30000);

  let tmpDir;

  beforeEach(() => {
    tmpDir = makeTmpDir();
  });

  afterEach(() => {
    cleanDir(tmpDir);
  });

  it("packs and uploads without network or node_modules lookups for npm", async () => {
    const folder = path.join(tmpDir, "package");
    const uploaded = path.join(tmpDir, "uploaded.tgz");
    fs.mkdirSync(folder);
    writePkgJson(folder, { name: "com.acme.demo" });
    fs.writeFileSync(path.join(folder, "Script.cs"), "// test");

    const result = spawnSync(process.execPath, ["-r", MOCK, DIST], {
      encoding: "utf-8",
      env: {
        ...process.env,
        INPUT_PACKAGE_FOLDER: folder,
        INPUT_ACCESS_TOKEN: "test-token",
        INPUT_IS_PUBLIC: "false",
        MOCK_UPLOAD_FILE: uploaded,
      },
    });

    expect(result.stdout).toContain("Upload successful!");
    expect(result.status).toBe(0);
    expect(fs.readFileSync(uploaded).equals(await packFolder(folder))).toBe(true);
  });
});
