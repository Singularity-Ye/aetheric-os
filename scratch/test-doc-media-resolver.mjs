import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import ts from "typescript";

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "..");

class FakeTFile {
  constructor(p) {
    this.path = p;
    this.basename = path.basename(p, path.extname(p));
  }
}

function makeEl(tagName, ownerDocument) {
  const attrs = new Map();
  const listeners = new Map();
  const classSet = new Set();
  const styleMap = new Map();
  const el = {
    tagName: tagName.toUpperCase(),
    ownerDocument,
    children: [],
    parentNode: null,
    get parentElement() { return this.parentNode; },
    dataset: {},
    style: {
      setProperty(k, v) { styleMap.set(k, v); },
      removeProperty(k) { styleMap.delete(k); },
      get width() { return styleMap.get("width") || ""; },
      set width(v) { styleMap.set("width", v); },
      get height() { return styleMap.get("height") || ""; },
      set height(v) { styleMap.set("height", v); },
      get display() { return styleMap.get("display") || ""; },
      set display(v) { styleMap.set("display", v); },
    },
    textContent: "",
    type: "",
    get className() { return [...classSet].join(" "); },
    set className(val) {
      classSet.clear();
      for (const c of String(val || "").split(/\s+/).filter(Boolean)) classSet.add(c);
    },
    classList: {
      add(c) { classSet.add(c); },
      remove(c) { classSet.delete(c); },
      contains(c) { return classSet.has(c); },
      toggle(c) {
        if (classSet.has(c)) { classSet.delete(c); return false; }
        classSet.add(c); return true;
      },
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === "src") el._src = String(v);
      if (k === "alt") el._alt = String(v);
    },
    getAttribute(k) {
      if (k === "src" && el._src !== undefined) return el._src;
      if (k === "alt" && el._alt !== undefined) return el._alt;
      return attrs.get(k) ?? null;
    },
    get src() { return el._src || ""; },
    set src(v) { el._src = String(v); attrs.set("src", String(v)); },
    get alt() { return el._alt || ""; },
    set alt(v) { el._alt = String(v); attrs.set("alt", String(v)); },
    appendChild(child) {
      if (child.parentNode && child.parentNode !== el) {
        const idx = child.parentNode.children.indexOf(child);
        if (idx >= 0) child.parentNode.children.splice(idx, 1);
      }
      child.parentNode = el;
      el.children.push(child);
      return child;
    },
    insertBefore(newChild, refChild) {
      const idx = el.children.indexOf(refChild);
      newChild.parentNode = el;
      if (idx >= 0) el.children.splice(idx, 0, newChild);
      else el.children.push(newChild);
      return newChild;
    },
    replaceChildren(node) {
      el.children = [];
      el.appendChild(node);
    },
    addEventListener(type, fn) {
      const list = listeners.get(type) || [];
      list.push(fn);
      listeners.set(type, list);
    },
    click() {
      for (const fn of listeners.get("click") || []) fn({});
    },
    closest(selector) {
      const cls = selector.startsWith(".") ? selector.slice(1) : selector;
      let cur = el;
      while (cur) {
        if (cur.classList?.contains(cls)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelector(selector) {
      return el.querySelectorAll(selector)[0] || null;
    },
    querySelectorAll(selector) {
      const out = [];
      const isClass = selector.startsWith(".");
      const matchName = isClass ? selector.slice(1) : selector.toUpperCase();
      const walk = (node) => {
        for (const ch of node.children) {
          if (isClass ? ch.classList.contains(matchName) : ch.tagName === matchName) out.push(ch);
          walk(ch);
        }
      };
      walk(el);
      return out;
    },
  };
  return el;
}

const fakeDoc = {
  createElement(tag) { return makeEl(tag, fakeDoc); },
};

const src = fs.readFileSync(path.join(root, "src/aetheric/DocMediaResolver.ts"), "utf8");
const compiled = ts.transpileModule(src, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

const mod = { exports: {} };
const customRequire = (id) => {
  if (id === "obsidian") {
    return {
      App: class {},
      TFile: FakeTFile,
      normalizePath: (p) => String(p).replace(/\\/g, "/").replace(/\/+/g, "/"),
    };
  }
  return require(id);
};
new Function("exports", "module", "require", compiled)(mod.exports, mod, customRequire);

const { resolveRenderedVaultImages, enhanceEmbeddedIframes } = mod.exports;

const sourcePath = "03_生活簿（生活区）/游艺录/博德之门3/P43.md";
const imgFile = new FakeTFile("03_生活簿（生活区）/游艺录/博德之门3/images/BV1_p043.png");
const fakeApp = {
  metadataCache: {
    getFirstLinkpathDest: () => null,
  },
  vault: {
    getAbstractFileByPath: (p) => (p === imgFile.path ? imgFile : null),
    getResourcePath: (f) => `app://local/${f.path}`,
  },
};

const bodyEl = makeEl("div", fakeDoc);
const imgEl = makeEl("img", fakeDoc);
imgEl.setAttribute("src", "images/BV1_p043.png");
bodyEl.appendChild(imgEl);

const embedEl = makeEl("span", fakeDoc);
embedEl.className = "internal-embed";
embedEl.setAttribute("src", "images/BV1_p043.png");
bodyEl.appendChild(embedEl);

const iframeEl = makeEl("iframe", fakeDoc);
iframeEl.setAttribute("src", "https://player.bilibili.com/player.html?bvid=BV1cN411h7z7");
iframeEl.style.height = "100%";
iframeEl.style.width = "100%";
bodyEl.appendChild(iframeEl);

resolveRenderedVaultImages(fakeApp, bodyEl, sourcePath);
assert.equal(imgEl.src, `app://local/${imgFile.path}`);
const embedImg = embedEl.querySelector("img");
assert.ok(embedImg, "Unresolved image internal-embed should render an img element");
assert.equal(embedImg.src, `app://local/${imgFile.path}`);

enhanceEmbeddedIframes(bodyEl);
const shell = bodyEl.querySelector(".aos-doc-iframe-shell");
assert.ok(shell, "iframe should be wrapped in .aos-doc-iframe-shell");
assert.equal(iframeEl.style.height, "", "Inline height:100% must be stripped from iframe");
const btns = shell.querySelectorAll("button");
assert.equal(btns.length, 2, "Expected external-open and collapse toggle buttons");
btns[1].click();
assert.equal(shell.classList.contains("is-collapsed"), true);
assert.equal(btns[1].textContent, "展开画面");

const navSrc = fs.readFileSync(path.join(root, "src/aetheric/pages/NavigationPage.ts"), "utf8");
assert.ok(navSrc.includes("resolveRenderedVaultImages(") && navSrc.includes("enhanceEmbeddedIframes("));
assert.ok(navSrc.includes("unloadDocComponent()"));

console.log("DocMediaResolver contract tests passed!");
