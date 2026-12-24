// Preloaded with `node -r` by bundle.test.js. Fakes pckgs.io and its storage.
const fs = require("fs");
const nock = require("nock");

nock.disableNetConnect();

nock("https://registry.pckgs.io")
  .post("/uploads")
  .reply(200, { id: "session-1", url: "https://storage.test/upload" })
  .get("/uploads/session-1/finalize")
  .reply(200, {});

nock("https://storage.test")
  .put("/upload")
  .reply(200, (uri, body) => {
    // nock hands a binary body over as a hex string.
    fs.writeFileSync(process.env.MOCK_UPLOAD_FILE, Buffer.from(body, "hex"));
    return "";
  });
