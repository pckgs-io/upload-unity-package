const core = require("@actions/core");
const fs = require("fs");
const path = require("path");
const semver = require("semver");
const { readPackageJson } = require("./read-package-json");

function getPackageJson(folder) {
  const packageJsonPath = path.join(folder, "package.json");
  if (!fs.existsSync(packageJsonPath)) {
    throw new Error(`'package.json' not found in '${folder}'.`);
  }
  const json = readPackageJson(packageJsonPath);
  if (!json.name || typeof json.name !== "string" || json.name.trim() === "") {
    throw new Error(`'name' field in package.json is missing or invalid.`);
  }
  if (
    !json.version ||
    typeof json.version !== "string" ||
    json.version.trim() === ""
  ) {
    throw new Error(`'version' field in package.json is missing or invalid.`);
  }
  return json;
}

// "Name <email> (url)" is the string form npm allows for a person.
function parsePerson(person) {
  if (typeof person !== "string") return person || {};
  const fields = {
    name: person.match(/^[^(<]+/)?.[0].trim(),
    email: person.match(/<([^<>]+)>/)?.[1],
    url: person.match(/\(([^()]+)\)/)?.[1],
  };
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value));
}

function assertValidVersion(version) {
  // semver also reads "v1.0.0" and surrounding spaces, which must not be published.
  if (!semver.parse(version) || !/^\d\S*$/.test(version)) {
    throw new Error(`'${version}' is not a valid semantic version (e.g. 1.0.0).`);
  }
}

function applyOverrides(
  metadata,
  { version, contributorEmail, contributorName, contributorUrl },
) {
  let isUpdated = false;

  if (version) {
    metadata.version = version;
    isUpdated = true;
    core.info(`Package version is set to ${metadata.version}`);
  }
  if (contributorEmail || contributorName || contributorUrl) {
    metadata.author = parsePerson(metadata.author);
  }
  if (contributorEmail) {
    metadata.author.email = contributorEmail;
    isUpdated = true;
    core.info(`Package author email is set to ${metadata.author.email}`);
  }
  if (contributorName) {
    metadata.author.name = contributorName;
    isUpdated = true;
    core.info(`Package author name is set to ${metadata.author.name}`);
  }
  if (contributorUrl) {
    metadata.author.url = contributorUrl;
    isUpdated = true;
    core.info(`Package author url is set to ${metadata.author.url}`);
  }

  assertValidVersion(metadata.version);

  return { metadata, isUpdated };
}

module.exports = { getPackageJson, applyOverrides };
