// Checks a client's settings from the CLIENT_CONFIG env var (a GitHub Actions
// secret) and prints them as the client JSON, so they never sit in this public repo.
//
//   CLIENT_NAME=acme CLIENT_CONFIG='{"client":"Acme",...}' \
//     node installer/client-from-secret.mjs > installer/clients/acme.json
import path from "node:path";
import { fileURLToPath } from "node:url";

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

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.stdout.write(JSON.stringify(parseClientConfig(process.env.CLIENT_CONFIG, process.env.CLIENT_NAME), null, 2));
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
