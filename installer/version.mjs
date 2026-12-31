// Release version rules for the Claude Desktop bundles.
//
// Claude only accepts "Upload new version" (org) or an update (Desktop) when the
// manifest version is HIGHER than the one already installed, so every release
// for a client must be higher than every earlier one, including bundles that
// were uploaded before this check existed. That history is recorded as
// "version_floor" in the client JSON; tags record the rest.
//
//   node installer/version.mjs <tag>   e.g. client-ramatex-2.3.0 or mcpb-v2.3.0
//   -> prints the version, or exits 1 if it is not above every earlier release.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

/** Semver order for x.y.z[-pre]; a prerelease sorts below its release. */
export function compareVersions(a, b) {
  const pa = VERSION_RE.exec(a), pb = VERSION_RE.exec(b);
  if (!pa || !pb) throw new Error(`Invalid version "${pa ? b : a}" (expected x.y.z)`);
  for (let i = 1; i <= 3; i++) if (+pa[i] !== +pb[i]) return +pa[i] - +pb[i];
  if (pa[4] === pb[4]) return 0;
  if (!pa[4]) return 1;
  if (!pb[4]) return -1;
  const x = pa[4].split("."), y = pb[4].split(".");
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] === undefined) return -1;
    if (y[i] === undefined) return 1;
    const nx = /^\d+$/.test(x[i]), ny = /^\d+$/.test(y[i]);
    if (nx && ny && +x[i] !== +y[i]) return +x[i] - +y[i];
    if (nx !== ny) return nx ? -1 : 1;
    if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  }
  return 0;
}

/** { kind, client, version } from a release tag, or null. */
export function parseTag(tag) {
  let m = /^client-(.+)-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(tag);
  if (m) return { kind: "client", client: m[1], version: m[2], prefix: `client-${m[1]}-` };
  m = /^mcpb-v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(tag);
  if (m) return { kind: "generic", client: null, version: m[1], prefix: "mcpb-v" };
  return null;
}

/** Highest version among `floor` and existing tags with this prefix, except `excludeTag`. */
export function highestEarlier({ prefix, floor, tags, excludeTag }) {
  let best = floor && VERSION_RE.test(floor) ? floor : null;
  for (const t of tags) {
    if (t === excludeTag || !t.startsWith(prefix)) continue;
    const v = t.slice(prefix.length);
    if (VERSION_RE.test(v) && (!best || compareVersions(v, best) > 0)) best = v;
  }
  return best;
}

/** Throws unless `version` is above `earlier` (null = nothing released yet). */
export function assertAbove(version, earlier, what) {
  if (!VERSION_RE.test(version)) throw new Error(`Invalid version "${version}" (expected x.y.z)`);
  if (earlier && compareVersions(version, earlier) <= 0) {
    throw new Error(
      `${what} version ${version} must be higher than ${earlier}, the highest version already released ` +
      `(Claude rejects an upload or update that is not higher). Use a higher version, e.g. ${bumpPatch(earlier)}.`,
    );
  }
}

export function bumpPatch(v) {
  const m = VERSION_RE.exec(v);
  return m[4] ? `${m[1]}.${m[2]}.${m[3]}` : `${m[1]}.${m[2]}.${+m[3] + 1}`;
}

export function clientFloor(clientJsonPath) {
  if (!clientJsonPath || !existsSync(clientJsonPath)) return null;
  return JSON.parse(readFileSync(clientJsonPath, "utf8")).version_floor ?? null;
}

// Fixed locations, so a "git" planted elsewhere on PATH is never run.
const GIT_PATHS = [
  "/usr/bin/git", "/usr/local/bin/git", "/opt/homebrew/bin/git",
  String.raw`C:\Program Files\Git\cmd\git.exe`,
];

function listTags() {
  const git = GIT_PATHS.find((p) => existsSync(p));
  if (!git) throw new Error(`git not found in: ${GIT_PATHS.join(", ")}`);
  return execFileSync(git, ["tag", "--list"], { cwd: here, encoding: "utf8" }).split("\n").filter(Boolean);
}

/** The file in installer/clients/ with this name, or null. Never a path outside that folder. */
export function findClientFile(name) {
  const dir = path.join(here, "clients");
  const file = readdirSync(dir).find((f) => f === `${name}.json`);
  return file ? path.join(dir, file) : null;
}

// CLI: validate a release tag against the client floor and every earlier tag.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const tag = process.argv[2];
  const info = parseTag(tag ?? "");
  if (!info) { console.error(`Not a release tag: "${tag}" (expected client-<name>-x.y.z or mcpb-vx.y.z)`); process.exit(1); }
  const tags = listTags(); // highestEarlier keeps only this client's tags
  const floor = info.client ? clientFloor(findClientFile(info.client)) : null;
  try {
    assertAbove(info.version, highestEarlier({ prefix: info.prefix, floor, tags, excludeTag: tag }), info.client ? `Client "${info.client}"` : "Generic");
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  process.stdout.write(info.version);
}
