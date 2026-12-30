import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { PlannerConfigurationError } from "@editagent/shared";

const MAX_BYTES = 1024;
/** Reads the key of the provider once, at startup. No message says more than what is wrong with the
 * file: neither its path nor any of its bytes. */
export function readPlannerKey(path: string): string {
  const refuse = (problem: string): never => {
    throw new PlannerConfigurationError(
      "Agent worker",
      `Agent worker configuration error. The file of EDITAGENT_ANTHROPIC_API_KEY_FILE ${problem}.`,
    );
  };
  let file: number;
  try {
    // Without O_NONBLOCK a named pipe would hold the process here.
    file = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch {
    return refuse("cannot be opened");
  }
  try {
    // The open file, not the path: nobody can change what is checked before it is read.
    const status = fstatSync(file);
    if (!status.isFile()) return refuse("is not a regular file");
    if (status.mode & 0o007) return refuse("is open to every user: remove all rights of others");
    const bytes = Buffer.alloc(MAX_BYTES + 1),
      length = readSync(file, bytes, 0, bytes.length, 0);
    if (length > MAX_BYTES) return refuse("is too large for a key");
    const key = bytes.toString("latin1", 0, length).replace(/\r?\n$/, "");
    bytes.fill(0);
    // One line of visible ASCII. Anything else is no key and could not be sent as a header.
    return /^[\x21-\x7e]{16,}$/.test(key) ? key : refuse("does not hold one key");
  } finally {
    closeSync(file);
  }
}
