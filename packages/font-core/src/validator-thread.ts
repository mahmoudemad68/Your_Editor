/** Runs one validation. The host bounds this thread's heap and lifetime. */
import { parentPort, workerData } from "node:worker_threads";
import { FontRejected, type FontUploadFormat } from "@editagent/domain";
import { validateFont } from "./validate.js";

const { bytes, format } = workerData as { bytes: Uint8Array; format: FontUploadFormat };
validateFont(bytes, format).then(
  (font) => parentPort!.postMessage({ font }),
  (error: unknown) => {
    // Any other failure is thrown again: the host reports a crash, not a verdict.
    if (!(error instanceof FontRejected)) throw error;
    parentPort!.postMessage({ rejected: error.code });
  },
);
