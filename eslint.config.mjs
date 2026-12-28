import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import { dirname, relative, resolve, sep } from "node:path";

// tsconfig.exclude 不会阻止显式 import，按源文件位置检查实际目标。
const noLabImports = {
  create(context) {
    function check(node) {
      const source = node.source ?? node.arguments?.[0];
      const path = source?.type === "TemplateLiteral" && !source.expressions.length
        ? source.quasis[0].value.cooked : source?.value;
      if (typeof path !== "string") return;
      const target = path.startsWith("@/")
        ? resolve(import.meta.dirname, "src", path.slice(2))
        : resolve(dirname(context.filename), path);
      const root = relative(import.meta.dirname, target).split(sep)[0];
      if (root === "lab" || root === "lab-data") {
        context.report({ node: source, message: "Product code cannot import Lab code or data." });
      }
    }
    return {
      ImportDeclaration: check,
      ExportNamedDeclaration: check,
      ExportAllDeclaration: check,
      ImportExpression: check,
      "CallExpression[callee.name='require']": check,
    };
  },
};

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ["src/**/*.{ts,tsx,js,jsx,mts,mjs}"],
    plugins: { boundaries: { rules: { "no-lab": noLabImports } } },
    rules: { "boundaries/no-lab": "error" },
  },
  {
    rules: {
      // 与 TypeScript 一致，保留下划线前缀表示有意未用。
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
    },
  },
  globalIgnores([
    "lab/**",
    "lab-data/**",
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "coverage/**",
    "test-results/**",
    "playwright-report/**",
    ".tmp/**",
  ]),
]);

export default eslintConfig;
