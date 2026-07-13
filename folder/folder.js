"use strict";

const FID = location.hash.slice(1);
const port = browser.runtime.connect();
const EXT_BASE = browser.runtime.getURL('');
let S = null;
let myWindowId = null;

browser.windows.getCurrent().then(w => {
  myWindowId = w.id;
  render();
  // Selecting this group's tab opens its row underneath.
  port.postMessage({ op: "openGroup", folderId: FID, windowId: myWindowId });
});
port.onMessage.addListener(msg => { if (msg.type === "state") { S = msg.state; render(); } });
port.postMessage({ op: "init" });
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && myWindowId != null) {
    port.postMessage({ op: "openGroup", folderId: FID, windowId: myWindowId });
  }
});

document.getElementById("upBtn").onclick = () =>
  port.postMessage({ op: "reduceScope", windowId: myWindowId });
document.getElementById("newTabBtn").onclick = () =>
  port.postMessage({ op: "newTabInFolder", folderId: FID, windowId: myWindowId });
document.getElementById("newFolderBtn").onclick = () => {
  const title = prompt("Subfolder name:");
  if (title) port.postMessage({ op: "createFolder", title, parentId: FID });
};

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function isInternalTab(tab) {
  return tab.url && tab.url.startsWith(EXT_BASE);
}

function subtreeCount(fid) {
  const f = S.folders[fid];
  if (!f) return 0;
  let n = S.tabs.filter(t => S.tabFolder[t.id] === fid && !isInternalTab(t)).length;
  for (const c of f.children) n += subtreeCount(c);
  return n;
}

function crumbPath(fid) {
  const parts = [];
  let f = S.folders[fid];
  while (f) { parts.unshift(f.title); f = f.parentId ? S.folders[f.parentId] : null; }
  return ["root", ...parts].join(" / ");
}

function render() {
  if (!S || myWindowId == null) return;
  const folder = S.folders[FID];
  if (!folder) { document.getElementById("title").textContent = "(folder deleted)"; return; }

  document.title = "📁 " + folder.title;
  document.getElementById("title").textContent = "📁 " + folder.title;
  document.getElementById("crumb").textContent = crumbPath(FID);

  const direct = S.tabs.filter(t => t.windowId === myWindowId && S.tabFolder[t.id] === FID && !isInternalTab(t));
  document.getElementById("stats").textContent =
    `${direct.length} tab(s) here · ${folder.children.length} subfolder(s) · ${subtreeCount(FID)} tab(s) in subtree`;

  const strip = document.getElementById("innerTabs");
  strip.textContent = "";

  // Subfolders first: each is itself a tab that opens a page like this one (recursion).
  for (const cfid of folder.children) {
    const cf = S.folders[cfid];
    if (!cf) continue;
    const it = el("div", "itab folder");
    it.append(el("span", null, "📁"), el("span", "t", cf.title), el("span", "c", String(subtreeCount(cfid))));
    it.title = "Open subfolder (adds a row)";
    it.onclick = () => port.postMessage({ op: "openGroup", folderId: cfid, windowId: myWindowId });
    it.ondragover = e => e.preventDefault();
    it.ondrop = e => {
      e.preventDefault();
      const draggedTabId = e.dataTransfer.getData("text/x-tabforest-tab");
      if (draggedTabId) port.postMessage({ op: "moveTabToFolder", tabId: Number(draggedTabId), folderId: cfid });
    };
    strip.append(it);
  }

  // Direct sub-tabs of this folder.
  for (const t of direct) {
    const it = el("div", "itab" + (t.active ? " active" : ""));
    const img = el("img");
    img.src = t.favIconUrl || "";
    img.onerror = () => { img.style.visibility = "hidden"; };
    it.append(img, el("span", "t", t.title || t.url));
    it.title = t.url;
    it.onclick = () => port.postMessage({ op: "activateSub", tabId: t.id });
    it.draggable = true;
    it.ondragstart = e => e.dataTransfer.setData("text/x-tabforest-tab", String(t.id));
    it.ondragover = e => e.preventDefault();
    it.ondrop = e => {
      e.preventDefault();
      const draggedTabId = e.dataTransfer.getData("text/x-tabforest-tab");
      if (draggedTabId && Number(draggedTabId) !== t.id) {
        port.postMessage({ op: "groupTabs", targetTabId: t.id, draggedTabId: Number(draggedTabId), windowId: myWindowId });
      }
    };
    strip.append(it);
  }
}
