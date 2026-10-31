import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { build } from "esbuild";

async function loadBundled(entryPoint) {
  const result = await build({
    entryPoints: [entryPoint],
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
  });
  const source = result.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
}

const policy = await loadBundled("src/aetheric/KnowledgeIndexPolicy.ts");

assert.equal(policy.isKnowledgeIndexableExtension("md"), true);
assert.equal(policy.isKnowledgeIndexableExtension("MD"), true);
for (const extension of ["canvas", "pdf", "png", "webp", "py", "ts", "json", "jsonl", "log", "zip", "pptx", ""] ) {
  assert.equal(
    policy.isKnowledgeIndexableExtension(extension),
    false,
    `${extension || "extensionless files"} must stay outside the knowledge index`,
  );
}
assert.equal(policy.isKnowledgeIndexablePath("02_项目/正式笔记.md", "md"), true);
for (const path of [
  "02_项目/node_modules/pkg/README.md",
  "02_项目/dist/README.md",
  "02_项目/build/report.md",
  "02_项目/coverage/report.md",
  "02_项目/.agents/SKILL.md",
  "02_项目/__pycache__/README.md",
]) {
  assert.equal(policy.isKnowledgeIndexablePath(path, "md"), false, `${path} must stay outside the knowledge index`);
}

const indexSource = await readFile("src/aetheric/VaultIndexService.ts", "utf8");
const filterOffset = indexSource.indexOf("if (!isKnowledgeIndexablePath(file.path, file.extension))");
const metadataOffset = indexSource.indexOf("this.app.metadataCache.getFileCache(file)");
assert.ok(filterOffset >= 0 && filterOffset < metadataOffset, "Non-notes must be rejected before metadata allocation");
assert.match(indexSource, /if \(!this\.filesByPath\.has\(normalizedSource\)\) continue;/);
assert.match(indexSource, /if \(!this\.filesByPath\.has\(normalizedTarget\)\) continue;/);
assert.match(indexSource, /if \(structureChanged \|\| contentChanged\) this\.scheduleEmit/);

console.log("Vault knowledge-index policy tests passed");
