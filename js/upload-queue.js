import {
  deleteObject,
  getDownloadURL,
  ref,
  uploadBytesResumable
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-storage.js";
import {
  deleteDoc,
  doc,
  serverTimestamp,
  setDoc
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { auth, db, storage } from "./firebase-config.js";
import { getActiveRoomId } from "./rooms.js";

const queue = [];
const queueListeners = new Set();
let activeRoomId = null;
let uploadActive = false;

function emitQueueChange(detail = {}) {
  queueListeners.forEach((callback) => callback(getQueue()));
  window.dispatchEvent(
    new CustomEvent("buddychaty:upload-change", {
      detail: { queue: getQueue(), ...detail }
    })
  );
}

function sanitizePathPart(value) {
  return String(value || "")
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/^\.+/, "")
    .trim();
}

function sanitizeFolderPath(value) {
  return String(value || "")
    .split("/")
    .map((part) => sanitizePathPart(part))
    .filter(Boolean)
    .join("/");
}

function createQueueItem(file, folderPath = "") {
  return {
    id: crypto.randomUUID(),
    file,
    name: file.name,
    size: file.size,
    type: file.type || "application/octet-stream",
    folderPath: sanitizeFolderPath(folderPath),
    status: "queued",
    progress: 0,
    error: null,
    task: null,
    storagePath: null,
    fileId: null
  };
}

export function getQueue() {
  return queue.map((item) => ({ ...item, file: item.file, task: item.task }));
}

export function onUploadQueueChanged(callback) {
  if (typeof callback !== "function") {
    throw new TypeError("Upload callback must be a function");
  }
  queueListeners.add(callback);
  callback(getQueue());
  return () => queueListeners.delete(callback);
}

export function clearCompletedUploads() {
  for (let index = queue.length - 1; index >= 0; index -= 1) {
    if (["completed", "cancelled"].includes(queue[index].status)) {
      queue.splice(index, 1);
    }
  }
  emitQueueChange();
}

export function addFiles(files, folderPath = "") {
  const additions = Array.from(files || [])
    .filter((file) => file instanceof File)
    .map((file) => createQueueItem(file, folderPath));
  queue.push(...additions);
  emitQueueChange({ reason: "staged" });
  return additions;
}

function readEntriesRecursively(directoryReader) {
  return new Promise((resolve, reject) => {
    const entries = [];

    function readBatch() {
      directoryReader.readEntries((batch) => {
        if (!batch.length) {
          resolve(entries);
          return;
        }
        entries.push(...batch);
        readBatch();
      }, reject);
    }

    readBatch();
  });
}

async function traverseEntry(entry, parentPath = "") {
  if (entry.isFile) {
    const file = await new Promise((resolve, reject) => {
      entry.file(resolve, reject);
    });
    const folderPath = parentPath
      ? parentPath
      : file.webkitRelativePath
        ? file.webkitRelativePath.split("/").slice(0, -1).join("/")
        : "";
    addFiles([file], folderPath);
    return;
  }

  if (entry.isDirectory) {
    const folderName = sanitizePathPart(entry.name);
    const folderPath = parentPath ? `${parentPath}/${folderName}` : folderName;
    const reader = entry.createReader();
    const entries = await readEntriesRecursively(reader);

    for (const childEntry of entries) {
      await traverseEntry(childEntry, folderPath);
    }
  }
}

export async function addDroppedItems(dataTransferItems) {
  const items = Array.from(dataTransferItems || []);
  const traversals = [];

  for (const item of items) {
    const getAsEntry =
      item.webkitGetAsEntry
      || item.getAsEntry
      || null;
    if (getAsEntry) {
      const entry = getAsEntry.call(item);
      if (entry) {
        traversals.push(traverseEntry(entry));
        continue;
      }
    }
    const file = item.getAsFile?.();
    if (file) {
      addFiles([file]);
    }
  }

  await Promise.all(traversals);
  return getQueue();
}

export async function addEntry(entry) {
  await traverseEntry(entry);
  return getQueue();
}

export function setupUploadPickers({
  fileInput,
  folderInput,
  dropzone
} = {}) {
  const filesInput =
    fileInput
    || document.querySelector("[data-upload='files']")
    || document.getElementById("fileInput");
  const foldersInput =
    folderInput
    || document.querySelector("[data-upload='folder']")
    || document.getElementById("folderInput");
  const dropTarget =
    dropzone
    || document.querySelector("[data-upload='dropzone']")
    || document.getElementById("dropzone");
  const dropTargets = Array.from(
    document.querySelectorAll("[data-upload='dropzone']")
  );
  if (dropTarget && !dropTargets.includes(dropTarget)) {
    dropTargets.push(dropTarget);
  }

  filesInput?.addEventListener("change", (event) => {
    addFiles(event.target.files);
    event.target.value = "";
  });

  foldersInput?.addEventListener("change", (event) => {
    const files = Array.from(event.target.files || []);
    files.forEach((file) => {
      const relativePath =
        file.webkitRelativePath
        || file.relativePath
        || file.name;
      const parts = relativePath.split("/");
      const folderPath = parts.length > 1 ? parts.slice(0, -1).join("/") : "";
      addFiles([file], folderPath);
    });
    event.target.value = "";
  });

  dropTargets.forEach((target) => {
    target.addEventListener("dragover", (event) => {
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      target.classList.add("dragging");
    });
    target.addEventListener("dragleave", () => {
      target.classList.remove("dragging");
    });
    target.addEventListener("drop", (event) => {
      event.preventDefault();
      target.classList.remove("dragging");
      addDroppedItems(event.dataTransfer?.items).catch((error) => {
        window.dispatchEvent(
          new CustomEvent("buddychaty:upload-error", {
            detail: error
          })
        );
      });
    });
  });

  return () => {
    filesInput?.replaceWith(filesInput.cloneNode(true));
    foldersInput?.replaceWith(foldersInput.cloneNode(true));
  };
}

export function pauseUpload(itemId) {
  const item = queue.find((entry) => entry.id === itemId);
  if (item?.task && item.status === "uploading") {
    item.task.pause();
  }
}

export function resumeUpload(itemId) {
  const item = queue.find((entry) => entry.id === itemId);
  if (item?.task && ["paused", "error"].includes(item.status)) {
    item.status = "queued";
    item.task.resume();
    emitQueueChange();
  }
}

export async function cancelUpload(itemId) {
  const item = queue.find((entry) => entry.id === itemId);
  if (!item) {
    return;
  }
  if (item.task) {
    item.task.cancel();
  }
  item.status = "cancelled";
  item.progress = 0;
  emitQueueChange();
}

async function writeFileMetadata(item, roomId) {
  item.fileId = item.fileId || crypto.randomUUID();
  const downloadURL = await getDownloadURL(item.task.snapshot.ref);
  await setDoc(doc(db, "rooms", roomId, "files", item.fileId), {
    fileId: item.fileId,
    name: item.name,
    contentType: item.type,
    size: item.size,
    folderPath: item.folderPath,
    storagePath: item.storagePath,
    downloadURL,
    uploaderUid: auth.currentUser?.uid || null,
    uploadedAt: serverTimestamp()
  });
}

async function uploadItem(item, roomId) {
  item.status = "uploading";
  item.error = null;
  item.fileId = item.fileId || crypto.randomUUID();
  const storageSegments = [
    "rooms",
    sanitizePathPart(roomId),
    "files",
    item.fileId,
    sanitizeFolderPath(item.folderPath),
    sanitizePathPart(item.name)
  ].filter(Boolean);
  item.storagePath = storageSegments.join("/");

  const storageRef = ref(storage, item.storagePath);
  item.task = uploadBytesResumable(storageRef, item.file, {
    contentType: item.type
  });

  return new Promise((resolve, reject) => {
    item.task.on(
      "state_changed",
      (snapshot) => {
        item.progress =
          snapshot.totalBytes
            ? snapshot.bytesTransferred / snapshot.totalBytes
            : 0;
        item.status =
          snapshot.state === "paused"
            ? "paused"
            : "uploading";
        emitQueueChange({ itemId: item.id, state: snapshot.state });
      },
      (error) => {
        item.status = "error";
        item.error = error;
        emitQueueChange({ itemId: item.id, error });
        reject(error);
      },
      async () => {
        try {
          await writeFileMetadata(item, roomId);
          item.status = "completed";
          item.progress = 1;
          emitQueueChange({ itemId: item.id, state: "completed" });
          resolve(item);
        } catch (error) {
          item.status = "error";
          item.error = error;
          emitQueueChange({ itemId: item.id, error });
          reject(error);
        }
      }
    );
  });
}

export async function startUploadQueue(roomId) {
  if (uploadActive) {
    return;
  }
  if (!auth.currentUser) {
    throw new Error("Sign in before uploading files.");
  }

  const targetRoomId =
    roomId
    || activeRoomId
    || getActiveRoomId();
  if (!targetRoomId) {
    throw new Error("Join or create a room before uploading files.");
  }

  activeRoomId = targetRoomId;
  uploadActive = true;

  try {
    for (const item of queue) {
      if (item.status !== "queued" && item.status !== "paused") {
        continue;
      }
      await uploadItem(item, targetRoomId);
    }
  } finally {
    uploadActive = false;
  }
}

export async function removeQueuedFile(itemId) {
  const index = queue.findIndex((item) => item.id === itemId);
  if (index === -1) {
    return;
  }
  const [item] = queue.splice(index, 1);
  if (item.status === "completed" && item.fileId && activeRoomId) {
    await deleteObject(ref(storage, item.storagePath)).catch(() => {});
    await deleteDoc(doc(db, "rooms", activeRoomId, "files", item.fileId)).catch(() => {});
  }
  emitQueueChange();
}