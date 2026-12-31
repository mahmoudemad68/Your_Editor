const { forbidden } = require("./tools/architecture/forbidden-rules.cjs");

/** @type {import("dependency-cruiser").IConfiguration} */
module.exports = {
  forbidden,
  options: {
    doNotFollow: {
      path: "node_modules|^packages/(components|composition)/dist/",
    },
    // Imports of a workspace package resolve to its built files, so excluding `dist` also drops the
    // import. The entry points of the shared composition and of the components stay, for
    // the allow-list rules of both.
    exclude: {
      path: "(^|/)(?<!^packages/(components|composition)/)dist/|(^|/)(dist-test|\\.next|coverage|tests/architecture/fixtures)/",
    },
    tsPreCompilationDeps: true,
    // Resolve package subpaths, such as `@editagent/composition/react`, the way Node.js does.
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default", "types"],
    },
  },
};
