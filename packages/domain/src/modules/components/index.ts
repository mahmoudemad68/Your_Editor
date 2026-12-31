/** Public module id. Other modules must not import this folder. */
export const componentsModule = "components" as const;

export { Component } from "./component.js";
export * from "./component-manifest.js";
