/* TabForest bar - injected into pages.
 * Renders the open group path as stacked rows underneath the native tab strip:
 * row per level (recursion). Controls: ⬆ reduce scope, fold/unfold, ▲▼ to move
 * the displayed window of rows when there are more rows than MAX_ROWS.
 */

"use strict";

(() => {
  if (window.__tabforestBar) return;
  window.__tabforestBar = true;

  const MAX_ROWS = 3;
  const EXT_BASE = browser.runtime.getURL('');
  let S = null;
  let myWindowId = null;
  let myTabId = null;
  let folded = false;
  let rowOffset = 0; // index of first displayed row

  const port = browser.runtime.connect();
  port.onMessage.addListener(msg => {
    if (msg.type === "whoami") { myWindowId = msg.windowId; myTabId = msg.tabId; render(); }
    if (msg.type === "state") { S = msg.state; render(); }
  });
  port.postMessage({ op: "init" });

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function getBar() {
    let bar = document.getElementById("tabforest-bar");
    if (!bar) {
      bar = el("div");
      bar.id = "tabforest-bar";
      document.documentElement.appendChild(bar);
    }
    return bar;
  }

  function isInternalTab(tab) {
    return tab.url && tab.url.startsWith(EXT_BASE);
  }

  function tabsOf(fid) {
    return S.tabs.filter(t => t.windowId === myWindowId && S.tabFolder[t.id] === fid &&
      !Object.values(S.folderTabs).includes(t.id) && !isInternalTab(t));
  }

  function makeTabChip(t) {
    const chip = el("div", "tf-chip" + (t.active ? " active" : ""));
    const img = el("img");
    img.src = t.favIconUrl || "";
    img.onerror = () => { img.style.display = "none"; };
    chip.append(img, el("span", "tt", t.title || t.url));
    chip.title = t.url;
    chip.onclick = () => port.postMessage({ op: "activateSub", tabId: t.id });
    chip.draggable = true;
    chip.ondragstart = e => e.dataTransfer.setData("text/x-tabforest-tab", String(t.id));
    chip.ondragover = e => { e.preventDefault(); chip.classList.add("dragover"); };
    chip.ondragleave = () => chip.classList.remove("dragover");
    chip.ondrop = e => {
      e.preventDefault();
      chip.classList.remove("dragover");
      const dragged = e.dataTransfer.getData("text/x-tabforest-tab");
      if (dragged && Number(dragged) !== t.id) {
        port.postMessage({ op: "groupTabs", targetTabId: t.id, draggedTabId: Number(dragged), windowId: myWindowId });
      }
    };
    return chip;
  }

  function makeFolderChip(fid, open) {
    const f = S.folders[fid];
    const chip = el("div", "tf-chip folder" + (open ? " open" : ""));
    chip.append(el("span", null, "📁"), el("span", "tt", f.title));
    chip.title = "Open group (adds a row)";
    chip.onclick = () => port.postMessage({ op: "openGroup", folderId: fid, windowId: myWindowId });
    chip.ondragover = e => { e.preventDefault(); chip.classList.add("dragover"); };
    chip.ondragleave = () => chip.classList.remove("dragover");
    chip.ondrop = e => {
      e.preventDefault();
      chip.classList.remove("dragover");
      const dragged = e.dataTransfer.getData("text/x-tabforest-tab");
      if (dragged) port.postMessage({ op: "moveTabToFolder", tabId: Number(dragged), folderId: fid });
    };
    return chip;
  }

  function render() {
    if (!S || myWindowId == null) return;
    const path = (S.pathByWindow && S.pathByWindow[myWindowId]) || [];
    const bar = getBar();
    bar.innerHTML = "";
    if (!path.length) { bar.style.display = "none"; return; }
    bar.style.display = "";
    bar.classList.toggle("folded", folded);

    const total = path.length;
    if (rowOffset > total - 1) rowOffset = Math.max(0, total - MAX_ROWS);

    // Control strip.
    const ctl = el("div", "tf-ctl");
    const up = el("button", null, "⬆ reduce");
    up.title = "Close the deepest row (reduce scope)";
    up.onclick = () => port.postMessage({ op: "reduceScope", windowId: myWindowId });
    const fold = el("button", null, folded ? "▸ unfold" : "▾ fold");
    fold.title = "Fold/unfold all rows";
    fold.onclick = () => { folded = !folded; render(); };
    ctl.append(up, fold);
    if (total > MAX_ROWS) {
      const upA = el("button", null, "▲");
      upA.title = "Scroll rows up (towards root)";
      upA.onclick = () => { rowOffset = Math.max(0, rowOffset - 1); render(); };
      const downA = el("button", null, "▼");
      downA.title = "Scroll rows down (towards deepest)";
      downA.onclick = () => { rowOffset = Math.min(total - MAX_ROWS, rowOffset + 1); render(); };
      ctl.append(upA, downA);
    }
    const crumb = path.map(fid => (S.folders[fid] ? S.folders[fid].title : "?")).join(" / ");
    ctl.append(el("span", "tf-info",
      (folded ? crumb + " · " : "") + `rows ${Math.min(rowOffset + 1, total)}–${Math.min(rowOffset + MAX_ROWS, total)} of ${total}`));
    bar.append(ctl);

    if (folded) return;

    // One row per open level (windowed by rowOffset).
    const visible = path.slice(rowOffset, rowOffset + MAX_ROWS);
    visible.forEach((fid, i) => {
      const depth = rowOffset + i;
      const f = S.folders[fid];
      if (!f) return;
      const row = el("div", "tf-row");
      row.append(el("span", "tf-lvl", "L" + (depth + 1) + " 📁 " + f.title));
      for (const cfid of f.children) row.append(makeFolderChip(cfid, path[depth + 1] === cfid));
      for (const t of tabsOf(fid)) row.append(makeTabChip(t));
      bar.append(row);
    });
  }
})();
