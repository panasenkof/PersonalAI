import { readFileSync, readdirSync } from "node:fs";
import { join, posix } from "node:path";
import * as ts from "typescript";

// Only relative, static ES imports and re-exports between production TS/TSX modules.
// Keep paths relative to src so the same test works in a checkout or source archive.
function cyclicEdges(sources: Map<string, string>): string[] {
  const graph = new Map<string, Set<string>>();
  for (const [file, text] of sources) {
    const next = new Set<string>();
    graph.set(file, next);
    const ast = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
    for (const node of ast.statements) {
      if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) continue;
      const specifier = node.moduleSpecifier;
      if (!specifier || !ts.isStringLiteral(specifier) || !specifier.text.startsWith(".")) continue;
      const clause = ts.isImportDeclaration(node) ? node.importClause : node;
      if (clause?.isTypeOnly) continue;
      const bindings = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : node.exportClause;
      // A default import alongside named type imports still creates a dependency.
      if (bindings && "elements" in bindings && bindings.elements.length &&
          bindings.elements.every(item => item.isTypeOnly) &&
          !(ts.isImportDeclaration(node) && node.importClause?.name)) continue;

      const path = posix.join(posix.dirname(file), specifier.text).replace(/\.jsx?$/, "");
      const target = [path, path + ".ts", path + ".tsx", path + "/index.ts", path + "/index.tsx"]
        .find(candidate => sources.has(candidate));
      if (target) next.add(target);
    }
  }

  // An edge belongs to a cycle exactly when there is a path back to its source.
  const cycles: string[] = [];
  for (const [from, targets] of graph) {
    for (const to of targets) {
      const reachable = new Set([to]);
      for (const file of reachable) {
        if (file === from) {
          cycles.push(from + " -> " + to);
          break;
        }
        for (const dependency of graph.get(file)!) reachable.add(dependency);
      }
    }
  }
  return cycles.sort();
}

test("production imports have no new cyclic edges", () => {
  const root = join(__dirname, "..");
  const sources = new Map<string, string>();
  for (const name of readdirSync(root, { recursive: true, encoding: "utf8" })) {
    const file = name.replaceAll("\\", "/");
    if (!/\.tsx?$/.test(file) || /\.(d|spec|test)\.tsx?$/.test(file) ||
        /(^|\/)(__tests__|__mocks__|tests?)\//.test(file)) continue;
    sources.set(file, readFileSync(join(root, file), "utf8"));
  }
  expect(sources.has("direct-agent/engine.ts")).toBe(true);
  // Debt at fb74c834. Remove retired edges here in the same PR that breaks the cycle.
  expect(cyclicEdges(sources)).toEqual([
    "local-memory/search-index.ts -> local-memory/vector-jobs.ts",
    "local-memory/vector-jobs.ts -> local-memory/vectors.ts",
    "local-memory/vectors.ts -> local-memory/search-index.ts",
  ]);
});

test("type-only imports, type re-exports and comments do not introduce a cycle", () => {
  const files = new Map([
    ["a.ts", 'import "./b"'],
    ["b.ts", `import type { A } from "./a"
      import { type B } from "./a"
      export type { C } from "./a"
      export { type D } from "./a"
      // import "./a"`],
  ]);
  expect(cyclicEdges(files)).toEqual([]);
});

test("detects self-imports, re-exports and extra edges inside an existing cycle", () => {
  const files = new Map([
    ["a.ts", 'import Main, { type Props } from "./ui"; import "./c.js"'],
    ["ui/index.tsx", 'export * from "../c"'],
    ["c.ts", 'import "./a"; import "./c"'],
    ["caller.ts", 'import "./a"'],
  ]);
  expect(cyclicEdges(files)).toEqual([
    "a.ts -> c.ts", "a.ts -> ui/index.tsx", "c.ts -> a.ts", "c.ts -> c.ts", "ui/index.tsx -> c.ts",
  ]);
  files.set("c.ts", "export const value = 1");
  expect(cyclicEdges(files)).toEqual([]);
});
