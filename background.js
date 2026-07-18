/* TabForest prototype - background ("backend")
 * Model: folders (arbitrary nesting) + tab->folder assignment.
 * Any folder can be "switched to": its subtree's tabs are shown,
 * everything else (non-pinned) is hidden via tabs.hide().
 */

"use strict";

const state = {
  folders: {},            // id -> {id, title, parentId, children:[], collapsed, lastActiveTabId}
  rootFolders: [],        // ordered folder ids at root
  tabFolder: {},          // tabId -> folderId
  folderTabs: {},         // folderId -> tabId of its "folder tab" (extension page)
  activeFolderByWindow: {}, // windowId -> folderId | null (legacy)
  pathByWindow: {},        // windowId -> [folderId, ...] open row stack (root -> deepest)
  shownSubByWindow: {}     // windowId -> tabId of the grouped tab currently surfaced in the strip
};

let ports = [];
const opLock = { held: 0 };
let saveTimer = null;

function uuid() {
  return "f" + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

/* ---------- persistence ---------- */

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    await browser.storage.local.set({
      folders: state.folders,
      rootFolders: state.rootFolders,
      activeFolderByWindow: state.activeFolderByWindow
    });
  }, 200);
}

async function restore() {
  const data = await browser.storage.local.get(["folders", "rootFolders", "activeFolderByWindow"]);
  if (data.folders) state.folders = data.folders;
  if (data.rootFolders) state.rootFolders = data.rootFolders;
  if (data.activeFolderByWindow) state.activeFolderByWindow = data.activeFolderByWindow;
  // Rebuild tab->folder mapping from per-tab session values (survives restarts).
  const tabs = await browser.tabs.query({});
  for (const tab of tabs) {
    try {
      const ftOf = await browser.sessions.getTabValue(tab.id, "folderTabOf");
      if (ftOf && state.folders[ftOf]) { state.folderTabs[ftOf] = tab.id; continue; }
      const fid = await browser.sessions.getTabValue(tab.id, "folderId");
      if (fid && state.folders[fid]) state.tabFolder[tab.id] = fid;
    } catch (e) { /* tab may be gone */ }
  }
  broadcast();
}

/* ---------- model helpers ---------- */

function subtreeFolderIds(folderId) {
  const out = [];
  const walk = id => {
    const f = state.folders[id];
    if (!f) return;
    out.push(id);
    for (const c of f.children) walk(c);
  };
  walk(folderId);
  return out;
}

function tabsInSubtree(folderId, allTabs) {
  const ids = new Set(subtreeFolderIds(folderId));
  return allTabs.filter(t => ids.has(state.tabFolder[t.id]));
}

function isFolderTab(tabId) {
  return Object.values(state.folderTabs).includes(tabId);
}

function isInternalTab(tab) {
  return tab.url && tab.url.startsWith(browser.runtime.getURL(''));
}

function ungroupedTabs(allTabs) {
  return allTabs.filter(t => !isFolderTab(t.id) && !isInternalTab(t) &&
    (!state.tabFolder[t.id] || !state.folders[state.tabFolder[t.id]]));
}

function chainTo(folderId) {
  const out = [];
  let f = state.folders[folderId];
  while (f) { out.unshift(f.id); f = f.parentId ? state.folders[f.parentId] : null; }
  return out;
}

/* Native strip shows one "surface" tab per active group: the active tab itself.
 * Group root folder-tabs are hidden while a tab inside the group is active.
 * Other root groups still show their folder-tabs, and ungrouped tabs remain. */
async function applyVisibility(windowId) {
  opLock.held++;
  try {
    const allTabs = await browser.tabs.query({ windowId });
    const activeTab = allTabs.find(t => t.active);
    const activeFolderId = activeTab && state.tabFolder[activeTab.id] && state.folders[state.tabFolder[activeTab.id]]
      ? state.tabFolder[activeTab.id]
      : null;
    if (activeFolderId) state.activeFolderByWindow[windowId] = activeFolderId;
    else if (!state.activeFolderByWindow[windowId] && state.pathByWindow[windowId] && state.pathByWindow[windowId].length) {
      // keep last active folder while a folder tab is still focused
    } else {
      state.activeFolderByWindow[windowId] = null;
    }
    const skipFolders = new Set();
    if (activeFolderId) {
      for (const fid of chainTo(activeFolderId)) skipFolders.add(fid);
    }

    const rootFT = new Set(state.rootFolders.map(f => state.folderTabs[f]).filter(x => x != null));
    const rootFolderOfTab = new Map();
    for (const fid of state.rootFolders) {
      const tid = state.folderTabs[fid];
      if (tid) rootFolderOfTab.set(tid, fid);
    }

    const allowed = new Set();
    for (const t of allTabs) {
      if (t.pinned || t.active) { allowed.add(t.id); continue; }
      const rootFid = rootFolderOfTab.get(t.id);
      if (rootFid != null && !skipFolders.has(rootFid)) { allowed.add(t.id); continue; }
      if (isFolderTab(t.id)) continue;
      if (isInternalTab(t)) continue;
      if (!state.tabFolder[t.id] || !state.folders[state.tabFolder[t.id]]) { allowed.add(t.id); continue; }
      // any other grouped tab is hidden; it will appear in the sub-level row
    }
    const toShow = allTabs.filter(t => allowed.has(t.id) && t.hidden).map(t => t.id);
    const toHide = allTabs.filter(t => !allowed.has(t.id) && !t.hidden && !t.pinned).map(t => t.id);
    if (toShow.length) await browser.tabs.show(toShow);
    if (toHide.length) {
      if (browser.tabs.ungroup) { try { await browser.tabs.ungroup(toHide); } catch (e) {} }
      await browser.tabs.hide(toHide);
    }
    await mirrorNativeGroups(windowId, activeFolderId);
  } finally { opLock.held--; }
  broadcast();
}

/* Every folder is itself a real tab: an extension page that renders its
 * sub-tabs as an inner tab strip (browser-in-browser recursion). */
async function ensureFolderTab(folderId, windowId) {
  const existing = state.folderTabs[folderId];
  if (existing != null) {
    const t = await browser.tabs.get(existing).catch(() => null);
    if (t && t.windowId === windowId) return existing;
    if (t) { await browser.tabs.move(existing, { windowId, index: -1 }); return existing; }
    delete state.folderTabs[folderId];
  }
  const url = browser.runtime.getURL("folder/folder.html#" + folderId);
  const tab = await browser.tabs.create({ windowId, url, active: false });
  state.folderTabs[folderId] = tab.id;
  try { await browser.sessions.setTabValue(tab.id, "folderTabOf", folderId); } catch (e) {}
  return tab.id;
}

/* ---------- ops ---------- */

function createFolder(title, parentId) {
  const id = uuid();
  state.folders[id] = { id, title, parentId: parentId || null, children: [], collapsed: false, lastActiveTabId: null };
  if (parentId && state.folders[parentId]) state.folders[parentId].children.push(id);
  else state.rootFolders.push(id);
  scheduleSave();
  broadcast();
  return id;
}

function renameFolder(id, title) {
  if (state.folders[id]) { state.folders[id].title = title; scheduleSave(); broadcast(); }
}

function toggleCollapsed(id) {
  if (state.folders[id]) { state.folders[id].collapsed = !state.folders[id].collapsed; scheduleSave(); broadcast(); }
}

async function deleteFolder(id) {
  const ids = subtreeFolderIds(id);
  // Orphan tabs of the deleted subtree back to Ungrouped.
  for (const [tabId, fid] of Object.entries(state.tabFolder)) {
    if (ids.includes(fid)) {
      delete state.tabFolder[tabId];
      try { await browser.sessions.removeTabValue(Number(tabId), "folderId"); } catch (e) {}
    }
  }
  const f = state.folders[id];
  if (f) {
    if (f.parentId && state.folders[f.parentId]) {
      const arr = state.folders[f.parentId].children;
      arr.splice(arr.indexOf(id), 1);
    } else {
      state.rootFolders = state.rootFolders.filter(x => x !== id);
    }
  }
  for (const fid of ids) {
    if (state.folderTabs[fid] != null) {
      browser.tabs.remove(state.folderTabs[fid]).catch(() => {});
      delete state.folderTabs[fid];
    }
    delete state.folders[fid];
  }
  for (const [w, fid] of Object.entries(state.activeFolderByWindow)) {
    if (ids.includes(fid)) state.activeFolderByWindow[w] = null;
  }
  scheduleSave();
  broadcast();
}

function moveFolder(id, newParentId) {
  const f = state.folders[id];
  if (!f) return;
  if (newParentId && subtreeFolderIds(id).includes(newParentId)) return; // no cycles
  if (f.parentId && state.folders[f.parentId]) {
    const arr = state.folders[f.parentId].children;
    arr.splice(arr.indexOf(id), 1);
  } else {
    state.rootFolders = state.rootFolders.filter(x => x !== id);
  }
  f.parentId = newParentId || null;
  if (newParentId && state.folders[newParentId]) state.folders[newParentId].children.push(id);
  else state.rootFolders.push(id);
  scheduleSave();
  broadcast();
}

async function moveTabToFolder(tabId, folderId) {
  if (folderId && !state.folders[folderId]) return;
  if (folderId) state.tabFolder[tabId] = folderId;
  else delete state.tabFolder[tabId];
  try {
    if (folderId) await browser.sessions.setTabValue(tabId, "folderId", folderId);
    else await browser.sessions.removeTabValue(tabId, "folderId");
  } catch (e) {}
  scheduleSave();
  broadcast();
}

/* ---------- native tab-group mirroring (folder labels over the tab strip) ---------- */

const GROUP_COLORS = ["blue", "purple", "cyan", "orange", "yellow", "pink", "green", "grey", "red"];
let colorIdx = 0;

async function mirrorNativeGroups(windowId, folderId) {
  if (!browser.tabGroups) return; // older Firefox
  try {
    const allTabs = await browser.tabs.query({ windowId, hidden: false });
    // Group visible tabs per owning folder so folder names show natively over the tabs.
    const byFolder = new Map();
    for (const t of allTabs) {
      if (t.pinned) continue;
      const fid = state.tabFolder[t.id];
      if (!fid || !state.folders[fid]) continue;
      if (!byFolder.has(fid)) byFolder.set(fid, []);
      byFolder.get(fid).push(t.id);
    }
    for (const [fid, tabIds] of byFolder) {
      const groupId = await browser.tabs.group({ tabIds, createProperties: { windowId } });
      await browser.tabGroups.update(groupId, {
        title: state.folders[fid].title,
        color: GROUP_COLORS[colorIdx++ % GROUP_COLORS.length]
      });
    }
  } catch (e) { console.warn("native group mirror failed", e); }
}

/* ---------- group switching (the core feature) ---------- */

/* Switch the window to one tree level: the level's own folder-tab (if any),
 * its direct tabs, and one literal folder-tab per child subfolder. */
async function switchTo(folderId, windowId, activateTabId) {
  opLock.held++;
  try {
    let allTabs = await browser.tabs.query({ windowId });

    // Remember where the user was in the outgoing level.
    const prevFolderId = state.activeFolderByWindow[windowId] ?? null;
    const currentActive = allTabs.find(t => t.active);
    if (currentActive && prevFolderId && state.folders[prevFolderId]) {
      state.folders[prevFolderId].lastActiveTabId = currentActive.id;
    }

    // Materialize folder-tabs for this level: the level itself + each child folder.
    const childFolders = folderId ? (state.folders[folderId] ? state.folders[folderId].children : []) : state.rootFolders;
    const levelTabIds = [];
    if (folderId && state.folders[folderId]) levelTabIds.push(await ensureFolderTab(folderId, windowId));
    for (const cfid of childFolders) levelTabIds.push(await ensureFolderTab(cfid, windowId));

    allTabs = await browser.tabs.query({ windowId });
    const direct = folderId
      ? allTabs.filter(t => state.tabFolder[t.id] === folderId)
      : ungroupedTabs(allTabs);
    const target = allTabs.filter(t => levelTabIds.includes(t.id)).concat(direct);

    // 2. Activate: explicit request > remembered tab of the level > level's folder-tab > first.
    let toActivate = null;
    if (activateTabId != null) toActivate = target.find(t => t.id === activateTabId);
    if (!toActivate && folderId && state.folders[folderId] && state.folders[folderId].lastActiveTabId != null) {
      toActivate = target.find(t => t.id === state.folders[folderId].lastActiveTabId);
    }
    if (!toActivate && folderId) toActivate = target.find(t => t.id === state.folderTabs[folderId]);
    if (!toActivate) toActivate = target.find(t => t.active) || target[0];
    if (toActivate) await browser.tabs.update(toActivate.id, { active: true });

    // 3. Let applyVisibility surface only the active tab in the parent line and render the
    //    bar rows for the rest of the tree; other tabs at the same level stay visible.
    state.activeFolderByWindow[windowId] = folderId || null;
    state.pathByWindow[windowId] = chainTo(folderId);
    await applyVisibility(windowId);
    scheduleSave();
  } finally {
    opLock.held--;
  }
}

/* ---------- UI sync ---------- */

async function snapshot() {
  const tabs = await browser.tabs.query({});
  return {
    folders: state.folders,
    rootFolders: state.rootFolders,
    tabFolder: state.tabFolder,
    activeFolderByWindow: state.activeFolderByWindow,
    pathByWindow: state.pathByWindow,
    shownSubByWindow: state.shownSubByWindow,
    folderTabs: state.folderTabs,
    tabs: tabs.map(t => ({
      id: t.id, windowId: t.windowId, index: t.index, title: t.title, url: t.url,
      favIconUrl: t.favIconUrl, active: t.active, hidden: t.hidden, pinned: t.pinned,
      discarded: t.discarded
    }))
  };
}

async function broadcast() {
  if (!ports.length) return;
  const snap = await snapshot();
  for (const p of ports) {
    try { p.postMessage({ type: "state", state: snap }); } catch (e) {}
  }
}

browser.runtime.onConnect.addListener(port => {
  ports.push(port);
  port.onDisconnect.addListener(() => { ports = ports.filter(p => p !== port); });
  // Tell content-script bars which tab/window they live in.
  if (port.sender && port.sender.tab) {
    try {
      port.postMessage({ type: "whoami", windowId: port.sender.tab.windowId, tabId: port.sender.tab.id });
    } catch (e) {}
  }
  port.onMessage.addListener(async msg => {
    switch (msg.op) {
      case "init": broadcast(); break;
      case "createFolder": createFolder(msg.title, msg.parentId); break;
      case "renameFolder": renameFolder(msg.id, msg.title); break;
      case "deleteFolder": await deleteFolder(msg.id); break;
      case "moveFolder": moveFolder(msg.id, msg.newParentId); break;
      case "toggleCollapsed": toggleCollapsed(msg.id); break;
      case "moveTabToFolder": {
        await moveTabToFolder(msg.tabId, msg.folderId);
        const t = await browser.tabs.get(msg.tabId).catch(() => null);
        if (t) await applyVisibility(t.windowId);
        break;
      }
      case "switchTo": await switchTo(msg.folderId, msg.windowId, msg.activateTabId); break;
      case "groupTabs": {
        // Drop one tab onto another: both merge into a new group. The target tab
        // becomes the active surface tab in the parent line; a new sub-level row
        // appears with both tabs. Repeating inside a sub-level creates deeper layers.
        if (msg.targetTabId === msg.draggedTabId) break;
        const target = await browser.tabs.get(msg.targetTabId).catch(() => null);
        if (!target || isFolderTab(msg.targetTabId) || isFolderTab(msg.draggedTabId)) break;
        const parent = state.tabFolder[msg.targetTabId] || null;
        const title = (target.title || "group").slice(0, 24);
        const fid = createFolder(title, parent);
        await moveTabToFolder(msg.targetTabId, fid);
        await moveTabToFolder(msg.draggedTabId, fid);
        if (!parent) await ensureFolderTab(fid, target.windowId);
        state.activeFolderByWindow[target.windowId] = fid;
        state.pathByWindow[target.windowId] = chainTo(fid);
        state.shownSubByWindow[target.windowId] = null;
        await browser.tabs.update(msg.targetTabId, { active: true });
        await applyVisibility(target.windowId);
        break;
      }
      case "openGroup": {
        state.pathByWindow[msg.windowId] = chainTo(msg.folderId);
        broadcast();
        break;
      }
      case "reduceScope": {
        const p = state.pathByWindow[msg.windowId] || [];
        const np = p.slice(0, Math.max(0, p.length - 1));
        state.pathByWindow[msg.windowId] = np;
        await switchTo(np[np.length - 1] || null, msg.windowId);
        break;
      }
      case "activateSub": {
        const t = await browser.tabs.get(msg.tabId).catch(() => null);
        if (!t) break;
        if (state.tabFolder[t.id]) state.shownSubByWindow[t.windowId] = t.id;
        if (t.hidden) await browser.tabs.show(t.id);
        await browser.tabs.update(t.id, { active: true });
        await applyVisibility(t.windowId);
        break;
      }
      case "goUp": {
        const p = state.pathByWindow[msg.windowId] || [];
        const np = p.slice(0, Math.max(0, p.length - 1));
        state.pathByWindow[msg.windowId] = np;
        await switchTo(np[np.length - 1] || null, msg.windowId);
        break;
      }
      case "activateTab": await browser.tabs.update(msg.tabId, { active: true }); break;
      case "closeTab": await browser.tabs.remove(msg.tabId); break;
      case "newTabInFolder": {
        const t = await browser.tabs.create({ windowId: msg.windowId, active: true });
        if (msg.folderId) await moveTabToFolder(t.id, msg.folderId);
        break;
      }
    }
  });
});

/* ---------- tab event reconciliation ---------- */

browser.tabs.onCreated.addListener(async tab => {
  // New tabs stay ungrouped: they look and behave like normal tabs.
  broadcast();
});

browser.tabs.onRemoved.addListener(tabId => {
  delete state.tabFolder[tabId];
  for (const [w, tid] of Object.entries(state.shownSubByWindow)) {
    if (tid === tabId) delete state.shownSubByWindow[w];
  }
  for (const [fid, tid] of Object.entries(state.folderTabs)) {
    if (tid === tabId) delete state.folderTabs[fid];
  }
  for (const f of Object.values(state.folders)) {
    if (f.lastActiveTabId === tabId) f.lastActiveTabId = null;
  }
  scheduleSave();
  broadcast();
});

browser.tabs.onActivated.addListener(async ({ tabId, windowId }) => {
  if (opLock.held) return;
  const fid = state.tabFolder[tabId];
  if (fid && state.folders[fid]) {
    state.activeFolderByWindow[windowId] = fid;
    state.pathByWindow[windowId] = chainTo(fid);
    state.shownSubByWindow[windowId] = null;
  } else if (isFolderTab(tabId)) {
    const folderId = Object.entries(state.folderTabs).find(([, v]) => v === tabId)?.[0];
    if (folderId) {
      state.activeFolderByWindow[windowId] = folderId;
      state.pathByWindow[windowId] = chainTo(folderId);
      state.shownSubByWindow[windowId] = null;
    }
  } else {
    state.activeFolderByWindow[windowId] = null;
    state.pathByWindow[windowId] = [];
    state.shownSubByWindow[windowId] = null;
  }
  await applyVisibility(windowId);
});

for (const ev of ["onUpdated", "onMoved", "onAttached", "onDetached"]) {
  browser.tabs[ev].addListener(() => broadcast());
}

browser.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.title || changeInfo.url || changeInfo.favIconUrl) broadcast();
});

restore();
