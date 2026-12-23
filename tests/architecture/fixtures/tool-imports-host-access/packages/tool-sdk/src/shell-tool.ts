import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";

export const shellTool = { execFile, readFile };
