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

const captureUrlModule = await loadBundled("src/aetheric/CaptureUrlUtils.ts");
const queryModule = await loadBundled("src/aetheric/GraphQuery.ts");

assert.equal(captureUrlModule.capturePlatformId("https://x.com/example/status/42"), "x");
assert.equal(captureUrlModule.capturePlatformId("https://twitter.evil.example/status/42"), "generic", "Platform labels must use the hostname boundary");
assert.deepEqual(
  captureUrlModule.dedupeCaptureUrls("https://twitter.com/example/status/42?s=20\nhttps://x.com/i/web/status/42"),
  ["https://twitter.com/example/status/42?s=20"],
  "X share spellings must create one workbench job item",
);

const adjacencyData = new Map([
  ["workspace/a.md", new Map([["workspace/b.md", 2], ["outside/x.md", 9]])],
  ["workspace/b.md", new Map([["workspace/c.md", 1]])],
  ["outside/x.md", new Map([["workspace/a.md", 99]])],
]);
let adjacencyLookups = 0;
const adjacency = {
  get(source) {
    adjacencyLookups += 1;
    return adjacencyData.get(source);
  },
};
const candidatePaths = new Set(["workspace/a.md", "workspace/b.md", "workspace/c.md"]);
const localEdges = queryModule.collectCandidateGraphEdges(candidatePaths, adjacency, 320);
assert.equal(localEdges.length, 2, "Candidate edge lookup must exclude links outside the admitted lens");
assert.equal(localEdges[0].weight, 2, "Candidate edge lookup must preserve resolved-link weight");
assert.equal(adjacencyLookups, candidatePaths.size, "Edge lookup cost must be proportional to candidate nodes, not the full Vault index");
assert.equal(queryModule.collectCandidateGraphEdges(candidatePaths, adjacencyData, 1).length, 1, "Candidate edge lookup must honor the hard paint budget");

const indexSource = await readFile("src/aetheric/VaultIndexService.ts", "utf8");
const graphQueryBody = indexSource.slice(indexSource.indexOf("  getGraphData("), indexSource.indexOf("  private getRelatedPaths("));
assert.doesNotMatch(graphQueryBody, /Object\.entries\(this\.app\.metadataCache\.resolvedLinks\)/, "Budgeted graph queries must not rescan every Vault edge");
assert.match(indexSource, /private getGraphFilesByMtime\(\)/, "Graph candidate ordering must be cached across lens refreshes");

console.log("Graph query and indexing contract: passed");
