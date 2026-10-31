import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const source = fs.readFileSync("src/aetheric/PathResolver.ts", "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;

class MockTFolder {
  constructor(path) { this.path = path; }
}

const mockObsidian = {
  App: class {},
  TFolder: MockTFolder,
  normalizePath: (p) => (p || "").replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/+|\/+$/g, ""),
};

const module = { exports: {} };
const require = name => {
  if (name === "obsidian") return mockObsidian;
  throw new Error(`Unexpected dependency: ${name}`);
};
new Function("module", "exports", "require", compiled)(module, module.exports, require);

const { PathResolver, PATH_SLOT_DEFINITIONS } = module.exports;

function createMockApp(existingFolderPaths = []) {
  const folders = new Set(existingFolderPaths.map(p => (p || "").replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/+|\/+$/g, "")));
  return {
    vault: {
      getAbstractFileByPath: (path) => {
        const normalized = (path || "").replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/+|\/+$/g, "");
        if (folders.has(normalized)) {
          return new MockTFolder(normalized);
        }
        return null;
      },
    },
  };
}

// Test 1: Standard defaults when no configured settings and empty vault
{
  const app = createMockApp([]);
  const resolver = new PathResolver(app, () => undefined);

  assert.equal(resolver.getSlotPath("inbox"), "00_松果池（收件箱）");
  assert.equal(resolver.getSlotPath("knowledge"), "01_藏经阁（知识库）");
  assert.equal(resolver.getSlotPath("projects"), "02_丹炉间（项目区）");
  assert.equal(resolver.getSlotPath("lifestyle"), "03_生活簿（生活区）");
  assert.equal(resolver.getSlotPath("attachments"), "04_图库");
  assert.equal(resolver.getSlotPath("recycle"), "00_松果池（收件箱）/00_残卷回收站");
  assert.equal(resolver.getInspirationInbox(), "00_松果池（收件箱）/微信想法");
}

// Test 2: Heuristic discovery of candidate folder names
{
  const app = createMockApp(["Inbox", "Notes", "Projects", "Journal", "assets", "Trash"]);
  const resolver = new PathResolver(app, () => undefined);

  assert.equal(resolver.getSlotPath("inbox"), "Inbox");
  assert.equal(resolver.getSlotPath("knowledge"), "Notes");
  assert.equal(resolver.getSlotPath("projects"), "Projects");
  assert.equal(resolver.getSlotPath("lifestyle"), "Journal");
  assert.equal(resolver.getSlotPath("attachments"), "assets");
  assert.equal(resolver.getSlotPath("recycle"), "Trash");
}

// Test 3: User settings override
{
  const app = createMockApp(["00_松果池（收件箱）", "Custom/MyInbox"]);
  let settings = { inbox: "Custom/MyInbox" };
  const resolver = new PathResolver(app, () => settings);

  assert.equal(resolver.getSlotPath("inbox"), "Custom/MyInbox");
  assert.equal(resolver.resolve("inbox", "sub/note.md"), "Custom/MyInbox/sub/note.md");
}

// Test 4: Slot identification and nesting
{
  const app = createMockApp([]);
  const resolver = new PathResolver(app, () => undefined);

  assert.equal(resolver.identifySlot("00_松果池（收件箱）/微信想法/idea.md"), "inbox");
  assert.equal(resolver.identifySlot("00_松果池（收件箱）/00_残卷回收站/discarded.md"), "recycle");
  assert.equal(resolver.identifySlot("01_藏经阁（知识库）/思辨录/note.md"), "knowledge");
  assert.equal(resolver.identifySlot("02_丹炉间（项目区）/AOS/doc.md"), "projects");
  assert.equal(resolver.identifySlot("04_图库/cover.webp"), "attachments");
  assert.equal(resolver.identifySlot("random/unknown.md"), null);

  assert.equal(resolver.isInSlot("00_松果池（收件箱）/微信想法/idea.md", "inbox"), true);
  assert.equal(resolver.isInSlot("01_藏经阁（知识库）/note.md", "inbox"), false);
}

console.log("PathResolver semantic slots and heuristic discovery contract: passed");
