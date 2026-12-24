// Breaks the network, the input and the file system on purpose.
// The network and input scenarios run the committed bundle (dist/index.js).
const path = require("path");
const fs = require("fs");
const http = require("http");
const zlib = require("zlib");
const { spawn } = require("child_process");
const { packFolder } = require("../packer");
const { makeTmpDir, cleanDir, listTarEntries } = require("./helpers");

const DIST = path.resolve(__dirname, "../../dist/index.js");
const NETWORK = path.resolve(__dirname, "fixtures/chaos-network.js");
const TOKEN = "super-secret-token";
const PKG = JSON.stringify({ name: "com.acme.chaos", version: "1.0.0" });

jest.setTimeout(60000);

let tmpDir;
let folder;

beforeEach(() => {
  tmpDir = makeTmpDir();
  folder = path.join(tmpDir, "package");
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, "package.json"), PKG);
  fs.writeFileSync(path.join(folder, "Script.cs"), "// test");
});

afterEach(() => {
  cleanDir(tmpDir);
});

// --- server behaviours ---

const send = (res, status, body = {}) => {
  res.writeHead(status);
  res.end(typeof body === "string" ? body : JSON.stringify(body));
};

const healthy = (req, res) => {
  if (req.url === "/uploads") {
    return send(res, 200, { id: "s1", url: "https://storage.test:9000/upload" });
  }
  send(res, 200, req.url === "/upload" ? "" : {});
};

const dropMidResponse = (req, res) => {
  res.writeHead(200, { "Content-Length": 500 });
  res.write('{"id":');
  setTimeout(() => res.socket.destroy(), 20);
};

const hang = () => {};

// Applies `fault` to one route, the rest behaves.
const on = (route, fault, times = Infinity) => {
  let left = times;
  return (req, res) =>
    req.url.endsWith(route) && left-- > 0 ? fault(req, res) : healthy(req, res);
};

const status = (code, body) => (req, res) => send(res, code, body);

// --- runner ---

async function runAction({ handler = healthy, env = {}, offline = false } = {}) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      requests.push({ url: req.url, headers: req.headers, body: Buffer.concat(chunks) });
      handler(req, res);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  if (offline) await new Promise((resolve) => server.close(resolve));

  const child = spawn(process.execPath, ["-r", NETWORK, DIST], {
    env: {
      ...process.env,
      CHAOS_PORT: String(port),
      CHAOS_TIMEOUT_MS: "1000",
      INPUT_PACKAGE_FOLDER: folder,
      INPUT_ACCESS_TOKEN: TOKEN,
      INPUT_IS_PUBLIC: "false",
      ...env,
    },
  });
  let output = "";
  child.stdout.on("data", (data) => (output += data));
  child.stderr.on("data", (data) => (output += data));
  const code = await new Promise((resolve) => {
    const killer = setTimeout(() => child.kill(), 30000);
    child.on("close", (exitCode) => {
      clearTimeout(killer);
      resolve(exitCode);
    });
  });

  server.closeAllConnections();
  server.close();

  const calls = (suffix) => requests.filter((r) => r.url.endsWith(suffix));
  return { code, output, requests, calls };
}

// The one rule: exit code 0 means the package was published, and nothing else does.
function expectFailure(result, message) {
  expect(result.output).not.toContain("Upload successful!");
  expect(result.output).toMatch(message);
  expect(result.code).toBe(1);
}

function expectSuccess(result) {
  expect(result.output).toContain("Upload successful!");
  expect(result.code).toBe(0);
}

function uploadedPackageJson(result) {
  const tarball = zlib.gunzipSync(result.calls("/upload")[0].body);
  for (let offset = 0; offset < tarball.length; ) {
    const name = tarball.toString("utf-8", offset, offset + 100).replace(/\0.*$/s, "");
    const size = parseInt(tarball.toString("ascii", offset + 124, offset + 136), 8) || 0;
    if (name === "package/package.json") {
      return JSON.parse(tarball.toString("utf-8", offset + 512, offset + 512 + size));
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error("package.json is not in the tarball");
}

describe("chaos: network", () => {
  it("publishes when nothing goes wrong, keeping the port of the storage URL", async () => {
    const result = await runAction();

    expectSuccess(result);
    expect(result.output).toContain("PUT storage.test:9000/upload");
    const [upload] = result.calls("/upload");
    expect(upload.headers["content-length"]).toBe(String(upload.body.length));
  });

  it.each([
    ["creating the session", "/uploads", 3],
    ["uploading", "/upload", 3],
    ["finalizing", "/finalize", 1],
  ])("fails when the connection drops while %s", async (_, route, attempts) => {
    const result = await runAction({ handler: on(route, dropMidResponse) });

    expectFailure(result, /::error::Request failed/);
    expect(result.calls(route)).toHaveLength(attempts);
  });

  it("gives up on a server that never answers", async () => {
    const result = await runAction({ handler: hang });

    expectFailure(result, /timeout/i);
  });

  it("fails when the server cannot be reached", async () => {
    const result = await runAction({ offline: true });

    expectFailure(result, /ECONNREFUSED/);
  });

  it.each([429, 500, 502, 503, 504])("recovers from a single %i", async (code) => {
    const result = await runAction({ handler: on("/upload", status(code, "busy"), 1) });

    expectSuccess(result);
    expect(result.calls("/upload")).toHaveLength(2);
  });

  // The first request may have published the package already.
  it.each([500, 502, 503, 504])("does not send finalize again after a %i", async (code) => {
    const result = await runAction({ handler: on("/finalize", status(code, "busy"), 1) });

    expectFailure(result, new RegExp(`${code} busy`));
    expect(result.calls("/finalize")).toHaveLength(1);
  });

  it("retries a rate limited finalize", async () => {
    const result = await runAction({ handler: on("/finalize", status(429, "slow down"), 1) });

    expectSuccess(result);
    expect(result.calls("/finalize")).toHaveLength(2);
  });

  it("stops after three attempts", async () => {
    const result = await runAction({ handler: on("/uploads", status(503, "down")) });

    expectFailure(result, /503 down/);
    expect(result.requests).toHaveLength(3);
  });

  it.each([
    ["a rejected token", "/uploads", 401],
    ["an expired upload URL", "/upload", 403],
    ["a failed finalize after the upload", "/finalize", 409],
  ])("does not retry %s", async (_, route, code) => {
    const result = await runAction({ handler: on(route, status(code, "no")) });

    expectFailure(result, new RegExp(`${code} no`));
    expect(result.calls(route)).toHaveLength(1);
  });

  it("fails on a redirect instead of following it", async () => {
    const result = await runAction({
      handler: on("/uploads", (req, res) => {
        res.writeHead(302, { Location: "/upload" });
        res.end();
      }),
    });

    expectFailure(result, /302/);
    expect(result.requests).toHaveLength(1);
  });

  it("explains a 200 that is not an upload session", async () => {
    const result = await runAction({
      handler: on("/uploads", status(200, "<html>maintenance</html>")),
    });

    expectFailure(result, /no upload session/);
  });

  it("keeps the token out of the log when the server echoes it", async () => {
    const result = await runAction({
      handler: (req, res) => send(res, 401, `bad header: ${req.headers.authorization}`),
    });

    expectFailure(result, /bad header: Bearer \*\*\*/);
    expect(result.output).not.toContain(TOKEN);
  });
});

describe("chaos: input", () => {
  const writePackageJson = (content) =>
    fs.writeFileSync(path.join(folder, "package.json"), content);
  const onDisk = () => fs.readFileSync(path.join(folder, "package.json"), "utf-8");

  it("accepts a package.json with a byte order mark", async () => {
    writePackageJson(`\uFEFF${PKG}`);

    expectSuccess(await runAction());
  });

  it("keeps a string author when a contributor field is added", async () => {
    const original = JSON.stringify({
      name: "com.acme.chaos",
      version: "1.0.0",
      author: "Ali Veli (https://ali.example)",
    });
    writePackageJson(original);

    const result = await runAction({ env: { INPUT_CONTRIBUTOR_EMAIL: "a@b.co" } });

    expectSuccess(result);
    expect(uploadedPackageJson(result).author).toEqual({
      name: "Ali Veli",
      email: "a@b.co",
      url: "https://ali.example",
    });
    expect(onDisk()).toBe(original);
  });

  it.each([
    ["success", healthy],
    ["failure", on("/finalize", status(409, "no"))],
  ])("leaves package.json on disk alone after a %s", async (_, handler) => {
    const result = await runAction({ handler, env: { INPUT_VERSION: "2.0.0" } });

    expect(uploadedPackageJson(result).version).toBe("2.0.0");
    expect(onDisk()).toBe(PKG);
  });

  it.each(["not-a-version", "v1.0.0", "1.0", " 1.0.0 x"])(
    "rejects version '%s' before any request",
    async (version) => {
      const result = await runAction({ env: { INPUT_VERSION: version } });

      expectFailure(result, /not a valid semantic version/);
      expect(result.requests).toHaveLength(0);
    },
  );

  it.each([
    ["broken JSON", "{ name:", {}, /JSON/],
    ["an empty file", "", {}, /JSON/],
    ["a name without an organization", '{"name":"x","version":"1.0.0"}', {}, /Organization/],
    ["is_public: yes", PKG, { INPUT_IS_PUBLIC: "yes" }, /is_public/],
  ])("fails on %s before any request", async (_, content, env, message) => {
    writePackageJson(content);

    const result = await runAction({ env });

    expectFailure(result, message);
    expect(result.requests).toHaveLength(0);
  });
});

describe("chaos: file system", () => {
  afterEach(() => {
    jest.dontMock("npm-packlist");
  });

  it("does not follow a link that leaves the package", async () => {
    const outside = path.join(tmpDir, "outside");
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, "secret.txt"), "secret");
    // "junction" needs no special rights on Windows and is ignored elsewhere.
    fs.symlinkSync(outside, path.join(folder, "Linked"), "junction");

    const entries = await listTarEntries(await packFolder(folder));

    expect(entries.sort()).toEqual(["package/Script.cs", "package/package.json"]);
  });

  it("fails when a file disappears between listing and packing", async () => {
    let packInRace;
    jest.isolateModules(() => {
      jest.doMock("npm-packlist", () => async () => ["package.json", "Gone.cs"]);
      packInRace = require("../packer").packFolder;
    });

    await expect(packInRace(folder)).rejects.toThrow("Gone.cs");
  });
});
