const fs = require("fs");

// Files saved on Windows often start with a byte order mark, which JSON.parse rejects.
function readPackageJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf-8").replace(/^\uFEFF/, ""));
}

module.exports = { readPackageJson };
