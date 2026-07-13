"use strict";

const IS_POPUP = location.search.includes("popup");
if (IS_POPUP) document.documentElement.classList.add("popup");

const port = browser.runtime.connect();
const EXT_BASE = browser.runtime.getURL('');
let S = null;           // latest state snapshot from background
let myWindowId = null;

browser.windows.getCurrent().then(w => { myWindowId = w.id; render(); });

port.onMessage.addListener(msg => {
  if (msg.type === "state") { S = msg.state; render(); }
});
port.postMessage({ op: "init" });

document.getElementById("newFolderBtn").onclick = () => {
  const title = prompt("Folder name:");
  if (title) port.postMessage({ op: "createFolder", title, parentId: null });
};
document.getElementById("showUngroupedBtn").onclick = () => {
  port.postMessage({ op: "switchTo", folderId: null, windowId: myWindowId });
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

function tabsOf(folderId) {
  return S.tabs.filter(t => t.windowId === myWindowId && S.tabFolder[t.id] === folderId && !isInternalTab(t));
}
function subtreeCount(fid) {
  const f = S.folders[fid];
  let n = tabsOf(fid).length;
  for (const c of f.children) n += subtreeCount(c);
  return n;
}

function render() {
  if (!S || myWindowId == null) return;
  const tree = document.getElementById("tree");
  tree.textContent = "";
  const activeFolder = S.activeFolderByWindow[myWindowId] ?? null;

  const renderTab = (tab, depth, container) => {
    const row = el("div", "row" + (tab.active ? " activeTab" : "") + (tab.hidden ? " hiddenTab" : ""));
    row.style.paddingLeft = 8 + depth * 14 + "px";
    row.draggable = true;
    const fav = el("img", "favicon");
    fav.src = tab.favIconUrl || "chrome://branding/content/icon32.png";
    fav.onerror = () => { fav.style.visibility = "hidden"; };
    row.append(fav, el("span", "ttitle", tab.title || tab.url));
    const closeBtn = el("button", "rowBtn", "✕");
    closeBtn.title = "Close tab";
    closeBtn.onclick = e => { e.stopPropagation(); port.postMessage({ op: "closeTab", tabId: tab.id }); };
    row.append(closeBtn);
    row.onclick = () => { port.postMessage({ op: "activateTab", tabId: tab.id }); if (IS_POPUP) window.close(); };
    row.ondragstart = e => e.dataTransfer.setData("text/x-tabforest-tab", String(tab.id));
    row.ondragover = e => e.preventDefault();
    row.ondrop = e => {
      e.preventDefault();
      e.stopPropagation();
      const draggedTabId = e.dataTransfer.getData("text/x-tabforest-tab");
      if (draggedTabId && Number(draggedTabId) !== tab.id) {
        port.postMessage({ op: "groupTabs", targetTabId: tab.id, draggedTabId: Number(draggedTabId), windowId: myWindowId });
      }
    };
    container.append(row);
  };

  const renderFolder = (fid, depth, container) => {
    const f = S.folders[fid];
    if (!f) return;
    const row = el("div", "row" + (fid === activeFolder ? " activeGroup" : ""));
    row.style.paddingLeft = 8 + depth * 14 + "px";
    row.draggable = true;

    const twisty = el("span", "twisty", f.collapsed ? "▸" : "▾");
    twisty.onclick = e => { e.stopPropagation(); port.postMessage({ op: "toggleCollapsed", id: fid }); };
    row.append(twisty, el("span", "ficon", "📁"), el("span", "ftitle", f.title),
               el("span", "count", String(subtreeCount(fid))));

    const switchBtn = el("button", "switchBtn", "▶");
    switchBtn.title = "Switch to this workspace";
    switchBtn.onclick = e => { e.stopPropagation(); port.postMessage({ op: "switchTo", folderId: fid, windowId: myWindowId }); if (IS_POPUP) window.close(); };
    const addSub = el("button", "rowBtn", "+");
    addSub.title = "New subfolder";
    addSub.onclick = e => {
      e.stopPropagation();
      const title = prompt("Subfolder name:");
      if (title) port.postMessage({ op: "createFolder", title, parentId: fid });
    };
    const newTab = el("button", "rowBtn", "⊕");
    newTab.title = "New tab in this folder";
    newTab.onclick = e => { e.stopPropagation(); port.postMessage({ op: "newTabInFolder", folderId: fid, windowId: myWindowId }); };
    const ren = el("button", "rowBtn", "✎");
    ren.title = "Rename";
    ren.onclick = e => {
      e.stopPropagation();
      const title = prompt("Rename folder:", f.title);
      if (title) port.postMessage({ op: "renameFolder", id: fid, title });
    };
    const del = el("button", "rowBtn", "🗑");
    del.title = "Delete folder (tabs move to Ungrouped)";
    del.onclick = e => { e.stopPropagation(); port.postMessage({ op: "deleteFolder", id: fid }); };
    row.append(switchBtn, addSub, newTab, ren, del);

    row.onclick = () => port.postMessage({ op: "switchTo", folderId: fid, windowId: myWindowId });
    row.ondragstart = e => e.dataTransfer.setData("text/x-tabforest-folder", fid);
    row.ondragover = e => { e.preventDefault(); row.classList.add("dragover"); };
    row.ondragleave = () => row.classList.remove("dragover");
    row.ondrop = e => {
      e.preventDefault();
      row.classList.remove("dragover");
      const tabId = e.dataTransfer.getData("text/x-tabforest-tab");
      const folderId = e.dataTransfer.getData("text/x-tabforest-folder");
      if (tabId) port.postMessage({ op: "moveTabToFolder", tabId: Number(tabId), folderId: fid });
      else if (folderId && folderId !== fid) port.postMessage({ op: "moveFolder", id: folderId, newParentId: fid });
    };
    container.append(row);

    if (!f.collapsed) {
      for (const c of f.children) renderFolder(c, depth + 1, container);
      for (const t of tabsOf(fid)) renderTab(t, depth + 1, container);
    }
  };

  // Folders first
  for (const fid of S.rootFolders) renderFolder(fid, 0, tree);

  // Ungrouped section
  const ungrouped = S.tabs.filter(t => t.windowId === myWindowId &&
    !isInternalTab(t) &&
    (!S.tabFolder[t.id] || !S.folders[S.tabFolder[t.id]]));
  const header = el("div", "row" + (activeFolder === null ? " activeGroup" : ""));
  header.append(el("span", "twisty", "•"), el("span", "ftitle", "Ungrouped"),
                el("span", "count", String(ungrouped.length)));
  header.onclick = () => port.postMessage({ op: "switchTo", folderId: null, windowId: myWindowId });
  header.ondragover = e => { e.preventDefault(); header.classList.add("dragover"); };
  header.ondragleave = () => header.classList.remove("dragover");
  header.ondrop = e => {
    e.preventDefault();
    header.classList.remove("dragover");
    const tabId = e.dataTransfer.getData("text/x-tabforest-tab");
    if (tabId) port.postMessage({ op: "moveTabToFolder", tabId: Number(tabId), folderId: null });
  };
  tree.append(header);
  for (const t of ungrouped) renderTab(t, 1, tree);
}
