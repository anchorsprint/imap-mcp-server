// Writes installer/clients/<name>.json from the CLIENT_CONFIG env var (a GitHub
// Actions secret), so a client's settings never sit in this public repo.
//
//   CLIENT_CONFIG='{"client":"Acme",...}' node installer/client-from-secret.mjs acme
//
// In Actions it also masks the server names and email hint, because GitHub masks
// the secret as a whole and not the single values inside the JSON.
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

/** The checked config. Errors never quote the input: the log is public. */
export function parseClientConfig(raw, name) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name ?? "")) throw new Error("Client name: letters, digits, _ and - only");
  if (!raw?.trim()) throw new Error(`No settings for client "${name}": add the repository secret ${secretName(name)}`);
  let config;
  try { config = JSON.parse(raw); } catch { throw new Error(`Secret ${secretName(name)} is not valid JSON`); }
  for (const key of ["client", "imap_host", "smtp_host", "version_floor"]) {
    if (typeof config?.[key] !== "string" || !config[key]) throw new Error(`Secret ${secretName(name)} has no "${key}"`);
  }
  return config;
}

/** acme-corp -> MCPB_CLIENT_ACME_CORP (the workflow builds the same name). */
export function secretName(name) {
  return `MCPB_CLIENT_${name.toUpperCase().replaceAll("-", "_")}`;
}

/** Values that must not show in a public log. */
export function valuesToMask(config) {
  return [...new Set([config.imap_host, config.smtp_host, config.email_hint].filter(Boolean))];
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const name = process.argv[2];
  try {
    const config = parseClientConfig(process.env.CLIENT_CONFIG, name);
    if (process.env.GITHUB_ACTIONS) for (const v of valuesToMask(config)) console.log(`::add-mask::${v}`);
    writeFileSync(path.join(here, "clients", `${name}.json`), JSON.stringify(config, null, 2));
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
