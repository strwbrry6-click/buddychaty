import {
  collection,
  onSnapshot
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { db } from "./firebase-config.js";

let unsubscribeFiles = null;
let activeRoomId = null;
let files = [];
let filter = "all";
let queryText = "";
const selectedIds = new Set();
const expandedPaths = new Set();
const downloadListeners = new Set();

export function onFileSelectionChanged(callback) {
  if (typeof callback !== "function") {
    throw new TypeError("Selection callback must be a function");
  }
  downloadListeners.add(callback);
  callback(getSelectedFiles());
  return () => downloadListeners.delete(callback);
}

export function getSelectedFiles() {
  return files.filter((file) => selectedIds.has(file.fileId));
}

export function getVisibleFileCount() {
  return buildTree().visibleFiles.length;
}

export function clearFileSelection() {
  selectedIds.clear();
  notifySelection();
  renderFileTree();
}

function notifySelection() {
  const selected = getSelectedFiles();
  downloadListeners.forEach((callback) => callback(selected));
  window.dispatchEvent(
    new CustomEvent("buddychaty:file-selection", {
      detail: { selected, visibleCount: getVisibleFileCount() }
    })
  );
}

function formatSize(bytes) {
  const value = Number(bytes || 0);
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${Math.round(value / 1024)} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`;
  return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function getFileKind(file) {
  const type = String(file.contentType || "").toLowerCase();
  const name = String(file.name || "").toLowerCase();
  if (type.startsWith("video/") || /\.(mp4|mov|mkv|webm|avi)$/i.test(name)) return "video";
  if (type.startsWith("image/") || /\.(png|jpe?g|gif|webp|svg)$/i.test(name)) return "image";
  return "file";
}

export function unsubscribeFileTree() {
  if (typeof unsubscribeFiles === "function") {
    unsubscribeFiles();
  }
  unsubscribeFiles = null;
  activeRoomId = null;
  files = [];
  renderFileTree();
}

export function subscribeToFileTree(roomId) {
  unsubscribeFileTree();
  activeRoomId = roomId;
  unsubscribeFiles = onSnapshot(
    collection(db, "rooms", roomId, "files"),
    (snapshot) => {
      files = snapshot.docs.map((fileDoc) => ({
        fileId: fileDoc.id,
        ...fileDoc.data()
      }));
      renderFileTree();
      notifySelection();
    },
    (error) => {
      window.dispatchEvent(
        new CustomEvent("buddychaty:file-error", {
          detail: error
        })
      );
    }
  );
}

function getRootName(file) {
  const parts = String(file.folderPath || "").split("/").filter(Boolean);
  return parts[0] || "Root";
}

function buildTree() {
  const root = new Map();
  const visibleFiles = files.filter((file) => {
    if (filter === "images" && getFileKind(file) !== "image") return false;
    if (filter === "videos" && getFileKind(file) !== "video") return false;
    if (filter === "folders") {
      return Boolean(String(file.folderPath || "").trim());
    }
    if (queryText) {
      const haystack = `${file.name} ${file.folderPath}`.toLowerCase();
      if (!haystack.includes(queryText.toLowerCase())) return false;
    }
    return true;
  });

  visibleFiles.forEach((file) => {
    const parts = String(file.folderPath || "").split("/").filter(Boolean);
    let node = root;
    parts.forEach((part) => {
      if (!node.has(part)) node.set(part, new Map());
      node = node.get(part);
    });
    if (!node.has("__files")) node.set("__files", []);
    node.get("__files").push(file);
  });

  return { root, visibleFiles };
}

function iconForFile(file) {
  const kind = getFileKind(file);
  if (kind === "image") {
    return `<img class="file-thumbnail" src="${escapeAttribute(file.downloadURL || "")}" alt="">`;
  }
  if (kind === "video") {
    return `<span class="file-icon video-icon" aria-hidden="true"><span></span></span>`;
  }
  return `<span class="file-icon document-icon" aria-hidden="true">≡</span>`;
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeAttribute(value) {
  return escapeHtml(value).replace(/'/g, "&#39;");
}

function rowCheckbox(file) {
  const checked = selectedIds.has(file.fileId) ? "checked" : "";
  return `
    <input type="checkbox" class="tree-checkbox file-select" data-file-id="${escapeAttribute(file.fileId)}" ${checked} aria-label="Select ${escapeAttribute(file.name)}">
  `;
}

function downloadButton(file) {
  return `
    <button type="button" class="single-download" data-download-id="${escapeAttribute(file.fileId)}" aria-label="Download ${escapeAttribute(file.name)}">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m0 0 5-5m-5 5-5-5M5 21h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
    </button>
  `;
}

function renderFiles(fileList) {
  return fileList.map((file) => `
    <div class="tree-file-row" data-file-id="${escapeAttribute(file.fileId)}">
      ${rowCheckbox(file)}
      ${iconForFile(file)}
      <span class="tree-file-name">${escapeHtml(file.name)}</span>
      <span class="tree-file-size">${formatSize(file.size)}</span>
      ${downloadButton(file)}
    </div>
  `).join("");
}

function renderNode(node, path = "") {
  return Array.from(node.entries()).map(([name, child]) => {
    if (name === "__files") return renderFiles(child);
    const folderPath = path ? `${path}/${name}` : name;
    const expanded = expandedPaths.has(folderPath);
    const folderFiles = collectFiles(child);
    const selectedInFolder = folderFiles.filter((file) => selectedIds.has(file.fileId)).length;
    const checked = folderFiles.length && selectedInFolder === folderFiles.length ? "checked" : "";
    const indeterminate = selectedInFolder > 0 && selectedInFolder < folderFiles.length ? "data-indeterminate=\"true\"" : "";
    return `
      <div class="tree-folder">
        <button type="button" class="tree-folder-toggle ${expanded ? "expanded" : ""}" data-folder="${escapeAttribute(folderPath)}" aria-expanded="${expanded}">
          <span class="folder-chevron">›</span>
          <input type="checkbox" class="tree-checkbox folder-select" data-folder="${escapeAttribute(folderPath)}" ${checked} ${indeterminate} aria-label="Select folder ${escapeAttribute(name)}">
          <span class="folder-icon" aria-hidden="true"></span>
          <span class="tree-folder-name">${escapeHtml(name)}</span>
          <span class="tree-folder-count">${folderFiles.length} item${folderFiles.length === 1 ? "" : "s"}</span>
        </button>
        ${expanded ? `<div class="tree-folder-content">${renderNode(child, folderPath)}</div>` : ""}
      </div>
    `;
  }).join("");
}

function collectFiles(node) {
  const found = [];
  node.forEach((value, key) => {
    if (key === "__files") found.push(...value);
    else found.push(...collectFiles(value));
  });
  return found;
}

export function setFileFilter(nextFilter) {
  filter = nextFilter;
  renderFileTree();
  notifySelection();
}

export function setFileSearch(nextText) {
  queryText = String(nextText || "");
  renderFileTree();
  notifySelection();
}

export function renderFileTree() {
  const container = document.getElementById("fileTree");
  if (!container) return;
  const { root, visibleFiles } = buildTree();

  if (!visibleFiles.length) {
    container.innerHTML = `
      <div class="empty-files">
        <div class="empty-files-icon">⌕</div>
        <p>No shared files found</p>
      </div>
    `;
  } else {
    container.innerHTML = renderNode(root);
  }

  container.querySelectorAll("[data-indeterminate='true']").forEach((checkbox) => {
    checkbox.indeterminate = true;
  });
}

export async function downloadFile(fileOrId) {
  const file = typeof fileOrId === "string"
    ? files.find((candidate) => candidate.fileId === fileOrId)
    : fileOrId;
  if (!file?.downloadURL) {
    throw new Error("This file does not have a download URL.");
  }
  const link = document.createElement("a");
  link.href = file.downloadURL;
  link.download = file.name || "download";
  link.target = "_blank";
  link.rel = "noopener";
  document.body.append(link);
  link.click();
  link.remove();
}

export async function downloadSelectedFiles() {
  const selected = getSelectedFiles();
  for (const file of selected) {
    await downloadFile(file);
    await new Promise((resolve) => window.setTimeout(resolve, 180));
  }
}

function toggleFolderSelection(folderPath, checked) {
  const { root } = buildTree();
  let node = root;
  String(folderPath).split("/").filter(Boolean).forEach((part) => {
    if (node?.has(part)) node = node.get(part);
  });
  collectFiles(node || new Map()).forEach((file) => {
    if (checked) selectedIds.add(file.fileId);
    else selectedIds.delete(file.fileId);
  });
  notifySelection();
  renderFileTree();
}

export function setupFileTreeInteractions() {
  const container = document.getElementById("fileTree");
  if (!container) return;

  container.addEventListener("change", (event) => {
    if (event.target.matches(".file-select")) {
      const fileId = event.target.dataset.fileId;
      if (event.target.checked) selectedIds.add(fileId);
      else selectedIds.delete(fileId);
      notifySelection();
      renderFileTree();
    }
    if (event.target.matches(".folder-select")) {
      event.stopPropagation();
      toggleFolderSelection(event.target.dataset.folder, event.target.checked);
    }
  });

  container.addEventListener("click", (event) => {
    if (event.target.matches(".folder-select")) return;
    const download = event.target.closest("[data-download-id]");
    if (download) {
      downloadFile(download.dataset.downloadId).catch((error) => {
        window.dispatchEvent(new CustomEvent("buddychaty:file-error", { detail: error }));
      });
      return;
    }
    const toggle = event.target.closest("[data-folder].tree-folder-toggle");
    if (toggle) {
      const folderPath = toggle.dataset.folder;
      if (expandedPaths.has(folderPath)) expandedPaths.delete(folderPath);
      else expandedPaths.add(folderPath);
      renderFileTree();
    }
  });
}