import { readFile } from "node:fs/promises";
import other from "../good-v1/manifest.js";
import { registry } from "../../registry.js";

export default [readFile, other, registry];
