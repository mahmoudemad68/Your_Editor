import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/dist-test/**",
      "**/.next/**",
      "**/node_modules/**",
      "**/.venv/**",
      "**/.turbo/**",
      "**/coverage/**",
      "tools/roadmap/**",
    ],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
  {
    // US-401: a component draws the same picture for the same frame and props, and loads nothing.
    files: ["packages/components/src/plugins/**"],
    rules: {
      "no-restricted-globals": [
        "error",
        ...[
          "Date",
          "performance",
          "crypto",
          "setTimeout",
          "setInterval",
          "requestAnimationFrame",
          "fetch",
          "XMLHttpRequest",
          "WebSocket",
          "EventSource",
          "Worker",
          "FontFace",
          "Image",
          "document",
          "window",
          "self",
          "globalThis",
          "navigator",
          "localStorage",
          "sessionStorage",
          "process",
          "eval",
          "Function",
        ].map((name) => ({ name, message: "A component uses its frame and its props only." })),
      ],
      "no-restricted-properties": [
        "error",
        { object: "Math", property: "random", message: "Use `random(seed)` of Remotion." },
      ],
      "no-restricted-imports": [
        "error",
        {
          name: "remotion",
          importNames: [
            "Img",
            "Video",
            "OffthreadVideo",
            "Html5Video",
            "Audio",
            "Html5Audio",
            "IFrame",
            "staticFile",
            "prefetch",
            "delayRender",
            "useDelayRender",
            "getInputProps",
          ],
          message: "A component loads nothing. The host gives it everything that it draws.",
        },
      ],
      "no-restricted-syntax": [
        "error",
        { selector: "ImportExpression", message: "Components are bundled at build time." },
        {
          selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
          message: "A prop is text, never markup.",
        },
      ],
    },
  },
  {
    files: ["packages/media-core/fixtures/**/*.js"],
    languageOptions: {
      globals: {
        process: "readonly",
        setInterval: "readonly",
      },
    },
  },
  {
    files: ["tools/benchmarks/rendering/**/*.mjs"],
    languageOptions: {
      globals: {
        Buffer: "readonly",
        URL: "readonly",
        console: "readonly",
        process: "readonly",
        setInterval: "readonly",
        setTimeout: "readonly",
        clearInterval: "readonly",
      },
    },
  },
  {
    files: ["apps/web/scripts/**/*.mjs"],
    languageOptions: {
      globals: {
        process: "readonly",
      },
    },
  },
  {
    files: ["tests/**/*.mjs"],
    languageOptions: {
      globals: {
        URL: "readonly",
        Buffer: "readonly",
        File: "readonly",
        Headers: "readonly",
        Request: "readonly",
        Response: "readonly",
        console: "readonly",
        fetch: "readonly",
        process: "readonly",
        setTimeout: "readonly",
      },
    },
  },
  {
    files: ["**/*.cjs"],
    languageOptions: {
      sourceType: "commonjs",
      globals: {
        module: "readonly",
        require: "readonly",
        __dirname: "readonly",
        __filename: "readonly",
      },
    },
    rules: {
      "@typescript-eslint/no-require-imports": "off",
    },
  },
);
