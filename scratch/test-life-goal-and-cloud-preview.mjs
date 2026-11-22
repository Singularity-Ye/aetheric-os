import assert from "node:assert/strict";
import fs from "node:fs";

const modeRail = fs.readFileSync(new URL("../src/aetheric/ui/ModeRailView.ts", import.meta.url), "utf8");
const adapter = fs.readFileSync(new URL("../src/aetheric/HamasxiangAdapter.ts", import.meta.url), "utf8");
const inspiration = fs.readFileSync(new URL("../src/aetheric/pages/InspirationPage.ts", import.meta.url), "utf8");
const modals = fs.readFileSync(new URL("../src/aetheric/pages/InspirationModals.ts", import.meta.url), "utf8");

assert.match(modeRail, /aos-mode-recycle-button/);
assert.match(inspiration, /renderInspirationRecycleBinPage/);
assert.match(inspiration, /待恢复 \/ 彻底删除/);
assert.match(inspiration, /openBatchPermanentDeleteModal/);
assert.doesNotMatch(inspiration, /"已归档灵感"/);
assert.doesNotMatch(modals, /输入「彻底删除」以确认不可逆操作/);

assert.match(adapter, /async issueAssetLink\(/);
assert.match(adapter, /http:\/\/127\.0\.0\.1:8766\/asset-link\/v1/);
assert.match(adapter, /ttlSeconds = 600/);
assert.match(adapter, /url\.startsWith\("https:\/\/"\)/);
assert.doesNotMatch(adapter, /saveSettings\([^)]*url/, "Cloud asset URLs must never be persisted in plugin settings");
assert.match(modals, /class CloudAssetPreviewModal extends Modal/);
assert.match(modals, /this\.image\.removeAttribute\("src"\)/);

console.log("Life goal ledger, archive/recycle entry, and cloud preview contract: passed");
