import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const source = fs.readFileSync(new URL("../src/aetheric/pages/ImageGovernancePanel.ts", import.meta.url), "utf8");
const ast = ts.createSourceFile("view.ts", source, ts.ScriptTarget.Latest, true);
let method;
function visit(node) {
  if (ts.isMethodDeclaration(node) && node.name.getText(ast) === "renderImageCatalog") method = node.getText(ast);
  ts.forEachChild(node, visit);
}
visit(ast);
assert.ok(method);
const compiled = ts.transpileModule(`class CatalogHarness { ${method} } module.exports = CatalogHarness;`, {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
}).outputText;
const notices = [];
const loaded = { exports: {} };
new Function("module", "Notice", compiled)(loaded, class { constructor(text) { notices.push(text); } });

class Element {
  constructor(tag = "div", options = {}) { this.tag = tag; this.text = options.text ?? ""; this.children = []; this.events = {}; this.value = ""; this.checked = false; }
  createEl(tag, options) { const node = new Element(tag, options); this.children.push(node); return node; }
  createDiv(options) { return this.createEl("div", options); }
  createSpan(options) { return this.createEl("span", options); }
  setAttribute() {}
  setText(text) { this.text = text; }
  empty() { this.children = []; }
  addEventListener(event, fn) { this.events[event] = fn; }
}
function all(root) { return [root, ...root.children.flatMap(all)]; }
const inventory = Array.from({ length: 21 }, (_, index) => ({ path: `${index ? "笔记/assets" : "04_图库"}/image-${index}.webp`, bytes: 100, format: "webp", noteCount: index % 2 }));
const view = new loaded.exports();
view.imageRegistrationSelection = new Set();
view.imageRegistrationReceipt = null;
view.imageRegistrationRunning = false;
let online = true;
let submitted = [];
view.plugin = {
  imageGovernance: {
    getLocalImageInventory: () => inventory,
    getSnapshot: () => ({ running: false, registry: { available: true, total: 2 }, cloud: { available: true, remoteVerifiedAssets: 1 } }),
    async registerImagePathsInPlace(paths) {
      submitted = paths;
      return { total: 2, registered: 1, failed: 1, items: [{ path: paths[0], assetId: "ast_sample" }, { path: paths[1], error: "图片摘要不匹配" }] };
    },
  },
  hamasxiangAdapter: { getSnapshot: () => ({ online }) },
};
view.metric = (parent, title, value, hint) => parent.createDiv({ text: `${title}:${value}:${hint}` });
view.formatBytes = bytes => `${bytes} B`;
view.renderMain = () => {};
view.actionButton = (parent, text, callback) => { const button = parent.createEl("button", { text }); button.events.click = callback; return button; };
view.context = view;
const root = new Element();
view.renderImageCatalog(root);
const nodes = () => all(root);
const search = nodes().find(node => node.tag === "input" && node.events.input);
search.value = "04_图库";
search.events.input();
assert.equal(nodes().filter(node => node.tag === "label").length, 1, "Search must filter paths without replacing the whole view");
search.value = "";
search.events.input();
const boxes = nodes().filter(node => node.tag === "input" && node.events.change);
for (const box of boxes) { box.checked = true; box.events.change(); }
assert.equal(view.imageRegistrationSelection.size, 20);
assert.equal(boxes[20].checked, false);
assert.equal(notices.length, 1);
view.imageRegistrationSelection = new Set(inventory.slice(0, 2).map(item => item.path));
await nodes().find(node => node.tag === "button" && node.text === "原位登记所选").events.click();
assert.deepEqual(submitted, inventory.slice(0, 2).map(item => item.path));
assert.deepEqual([...view.imageRegistrationSelection], [inventory[1].path], "Only successful entries are removed; failed selection must survive for retry");
assert.equal(view.imageRegistrationReceipt.failed, 1);
const retry = new Element();
online = false;
view.renderImageCatalog(retry);
assert.ok(all(retry).some(node => node.text.includes("图片摘要不匹配")), "Failure reason must remain visible");
assert.equal(all(retry).find(node => node.tag === "button" && node.text === "原位登记所选").disabled, true);
console.log("Image catalog behavior: search, selection cap, partial failure, retry and offline state passed");
