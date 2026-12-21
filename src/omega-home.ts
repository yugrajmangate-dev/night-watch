import { resolve } from "node:path";

/**
 * Omega encrypts its file stores with a key kept in OMEGA_HOME (default ~/.omega). Keep that key inside
 * the project, in the git-ignored .omega/ folder, unless the user chose another place. Losing the key
 * makes old ledgers unreadable.
 */
export function ensureOmegaHome(): string {
  process.env.OMEGA_HOME ??= resolve(import.meta.dirname, "..", ".omega");
  return process.env.OMEGA_HOME;
}
