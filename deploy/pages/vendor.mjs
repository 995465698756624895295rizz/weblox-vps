// Copy the pinned Scramjet browser files into pages/vendor for GitHub Pages.
//
//   cd deploy/pages && bun install && bun vendor.mjs
//
// GitHub Pages serves static files only, so the proxy's service worker, rewriter
// (WASM), controller and transport are committed by the deploy workflow's build,
// not by a server. pages/vendor is gitignored; versions live in package.json.
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");
const out = join(repo, "pages", "vendor");
const pkg = JSON.parse(await readFile(join(here, "package.json"), "utf8"));

const files = [
  ["@mercuryworkshop/scramjet", "dist/scramjet.js", "scramjet/scramjet.js"],
  ["@mercuryworkshop/scramjet", "dist/scramjet.wasm", "scramjet/scramjet.wasm"],
  ["@mercuryworkshop/scramjet-controller", "dist/controller.api.js", "controller/controller.api.js"],
  ["@mercuryworkshop/scramjet-controller", "dist/controller.inject.js", "controller/controller.inject.js"],
  ["@mercuryworkshop/scramjet-controller", "dist/controller.sw.js", "controller/controller.sw.js"],
  ["@mercuryworkshop/scramjet-utils", "dist/scramjet-utils.js", "utils/scramjet-utils.js"],
  ["@mercuryworkshop/libcurl-transport", "dist/index.js", "clients/libcurl-client.js"],
];

await rm(out, { recursive: true, force: true });
for (const [name, from, to] of files) {
  const target = join(out, to);
  await mkdir(dirname(target), { recursive: true });
  await cp(join(here, "node_modules", name, from), target);
}

const versions = Object.entries(pkg.dependencies)
  .map(([name, version]) => `${name}@${version}`)
  .join("\n");
await writeFile(join(out, "VERSIONS.txt"), `${versions}\n`);
console.log(`vendored ${files.length} files into pages/vendor`);
console.log(versions.split("\n").map((line) => `  ${line}`).join("\n"));
