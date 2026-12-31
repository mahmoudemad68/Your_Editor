/** The implementations of the components, for the render bundle and the in-browser preview. */
import { plugins } from "./discovered-components.generated.js";
import { ComponentFactory } from "./factory.js";

export * from "./factory.js";
export const builtinComponentFactory = new ComponentFactory(plugins);
