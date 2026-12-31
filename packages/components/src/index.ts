/** Manifests and the registry. This entry point has no React or Remotion import, so a process that
 * only lists and checks components does not load them. */
import { manifests } from "./discovered-manifests.generated.js";
import { ComponentRegistry } from "./registry.js";

export * from "./manifest.js";
export * from "./props.js";
export * from "./registry.js";
/** Every component package of this repository. An invalid one stops the process at its start. */
export const builtinComponents = new ComponentRegistry(manifests);
