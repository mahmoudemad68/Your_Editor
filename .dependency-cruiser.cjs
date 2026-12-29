const { forbidden } = require("./tools/architecture/forbidden-rules.cjs");

/** @type {import("dependency-cruiser").IConfiguration} */
module.exports = {
  forbidden,
  options: {
    doNotFollow: {
      path: "node_modules|^packages/composition/dist/",
    },
    // Imports of a workspace package resolve to its built files, so excluding `dist` also drops the
    // import. The entry points of the shared composition stay, for its allow-list rules.
    exclude: {
      path: "(^|/)(?<!^packages/composition/)dist/|(^|/)(dist-test|\\.next|coverage|tests/architecture/fixtures)/",
    },
    tsPreCompilationDeps: true,
    // Resolve package subpaths, such as `@editagent/composition/react`, the way Node.js does.
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default", "types"],
    },
  },
};
