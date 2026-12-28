import {
  getAuthHostWarning,
  onAuthUserChanged,
  signInWithGooglePopup,
  signInWithGoogleRedirect,
  signOutUser,
  updateCurrentUserProfile
} from "./auth.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { db } from "./firebase-config.js";
import {
  createRoom,
  joinRoom,
  leaveRoom,
  onRoomPresenceChanged
} from "./rooms.js";
import {
  sendMessage,
  subscribeToMessages,
  unsubscribeChat
} from "./chat.js";
import {
  clearFileSelection,
  downloadSelectedFiles,
  getVisibleFileCount,
  downloadFile,
  onFileSelectionChanged,
  setFileFilter,
  setFileSearch,
  setupFileTreeInteractions,
  subscribeToFileTree,
  unsubscribeFileTree
} from "./ui-tree.js";
import {
  onUploadQueueChanged,
  setupUploadPickers,
  startUploadQueue
} from "./upload-queue.js";

const DEFAULT_ROOM = "BC-4821";
let activeRoomId = null;
let uploadStarterPending = false;

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function showToast(message) {
  const region = document.getElementById("toastRegion");
  if (!region) return;
  const toast = document.createElement("div");
  toast.className = "toast";
  toast.textContent = message;
  region.append(toast);
  window.setTimeout(() => toast.remove(), 3000);
}

function renderAuthError(detail = {}) {
  const banner = document.getElementById("authErrorBanner");
  if (!banner) {
    showToast(`${detail.code || "auth/unknown"}: ${detail.message || "Authentication failed"}`);
    return;
  }

  const code = detail.code || "auth/unknown";
  document.getElementById("authErrorTitle").textContent = `Google sign-in: ${code}`;
  document.getElementById("authErrorGuidance").textContent =
    `${detail.guidance || "Check your network and Firebase Auth configuration."} ${detail.message || ""}`.trim();
  document.getElementById("authErrorDetails").textContent = [
    `code: ${code}`,
    `message: ${detail.message || "No error message provided."}`,
    detail.customData ? `customData: ${JSON.stringify(detail.customData)}` : "",
    detail.operation ? `operation: ${detail.operation}` : ""
  ].filter(Boolean).join("\n");
  const redirectButton = document.getElementById("authRedirectFallback");
  if (redirectButton) {
    redirectButton.hidden = ![
      "auth/popup-blocked",
      "auth/cancelled-popup-request",
      "auth/popup-closed-by-user"
    ].includes(code);
  }
  const popupButton = document.getElementById("authPopupFallback");
  if (popupButton) {
    popupButton.hidden = !String(detail.operation || "").includes("redirect") ||
      code === "auth/unauthorized-domain" || code === "auth/web-storage-unsupported";
  }
  banner.hidden = false;
}

function getSavedRoom() {
  try {
    return localStorage.getItem("buddychaty_room");
  } catch (error) {
    console.warn("[BuddyChaty] Could not read the saved room preference", error);
    return null;
  }
}

function saveRoom(roomId) {
  try {
    localStorage.setItem("buddychaty_room", roomId);
  } catch (error) {
    console.warn("[BuddyChaty] Could not save the room preference", error);
    showToast("Room joined, but this browser did not allow saving the room preference.");
  }
}

function formatTime(timestamp) {
  try {
    const date = timestamp?.toDate ? timestamp.toDate() : new Date(timestamp?.seconds * 1000 || Date.now());
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

function formatSize(bytes) {
  const value = Number(bytes || 0);
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${Math.round(value / 1024)} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`;
  return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function renderMessages(messages) {
  const list = document.getElementById("messageList");
  if (!list) return;
  if (!messages.length) {
    list.innerHTML = `<div class="empty-files"><p>Start the conversation.</p></div>`;
    return;
  }

  list.innerHTML = messages.map((message) => {
    const outgoing = message.senderUid === window.buddyChatyUser?.uid;
    const share = message.type === "file_share" ? message.fileShare : null;
    const avatar = message.senderPhotoURL
      ? `<img class="message-avatar" src="${escapeHtml(message.senderPhotoURL)}" alt="">`
      : `<span class="message-avatar"></span>`;
    const shareCard = share ? `
      <div class="file-share-card">
        <div class="file-share-title">
          <span class="folder-emoji">📁</span>
          <span>Folder: ${escapeHtml(share.folderPath || share.name)}<br><small>${escapeHtml(formatSize(share.size))}</small></span>
        </div>
        <button type="button" class="view-files-button" data-view-file="${escapeHtml(share.fileId)}" data-folder-path="${escapeHtml(share.folderPath)}">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" fill="none" stroke="currentColor" stroke-width="2"/></svg>
          View in Files
        </button>
      </div>
    ` : "";

    return `
      <div class="message-row ${outgoing ? "outgoing" : "incoming"}">
        ${outgoing ? "" : avatar}
        <div class="message-column">
          <div class="message-meta">
            ${outgoing ? "" : `<strong>${escapeHtml(message.senderName || "User")}</strong>&nbsp;&nbsp;`}
            ${escapeHtml(formatTime(message.createdAt))}
          </div>
          ${message.text ? `<div class="message-bubble">${escapeHtml(message.text)}</div>` : ""}
          ${shareCard}
        </div>
        ${outgoing ? avatar : ""}
      </div>
    `;
  }).join("");

  list.scrollTop = list.scrollHeight;
}

function renderPresence(users) {
  const count = document.getElementById("onlineCount");
  const avatars = document.getElementById("presenceAvatars");
  if (count) count.textContent = String(users.length);
  if (!avatars) return;
  avatars.innerHTML = users.slice(0, 4).map((user) => {
    if (user.photoURL) {
      return `<img class="presence-avatar" src="${escapeHtml(user.photoURL)}" alt="${escapeHtml(user.displayName || "Online user")}">`;
    }
    return `<span class="presence-avatar"></span>`;
  }).join("");
}

async function enterRoom(roomId) {
  if (activeRoomId === roomId) {
    return;
  }
  let target = roomId;
  try {
    await joinRoom(target);
  } catch (error) {
    if (String(error.message).includes("does not exist")) {
      target = await createRoom(target);
    } else {
      throw error;
    }
  }

  activeRoomId = target;
  document.getElementById("roomLabel").textContent = `Room: ${target}`;
  saveRoom(target);
  subscribeToMessages(target, renderMessages);
  subscribeToFileTree(target);
}

async function ensureDefaultRoom() {
  const roomFromUrl = new URLSearchParams(location.search).get("room");
  const target = roomFromUrl || getSavedRoom() || DEFAULT_ROOM;
  try {
    await enterRoom(target);
  } catch (error) {
    showToast(error.message || "Unable to join room");
  }
}

function setMobileTab(tab) {
  const chatPane = document.getElementById("chatPane");
  const filesPane = document.getElementById("filesPane");
  document.body.classList.toggle("mobile-files-active", tab === "files");
  document.querySelectorAll("[data-mobile-tab]").forEach((button) => {
    button.classList.toggle("active", button.dataset.mobileTab === tab);
  });
  chatPane.classList.toggle("mobile-hidden", tab !== "chat");
  filesPane.classList.toggle("mobile-hidden", tab !== "files");
}

function highlightFolder(folderPath) {
  setFileFilter("all");
  setFileSearch("");
  document.querySelectorAll("[data-file-filter]").forEach((button) => {
    button.classList.toggle("active", button.dataset.fileFilter === "all");
  });

  const parts = String(folderPath || "").split("/").filter(Boolean);
  if (!parts.length) return;

  let folder = "";
  parts.forEach((part) => {
    folder = folder ? `${folder}/${part}` : part;
  });

  window.setTimeout(() => {
    const toggle = Array.from(document.querySelectorAll("[data-folder].tree-folder-toggle"))
      .find((button) => button.dataset.folder === parts[0] || String(button.dataset.folder).startsWith(parts[0]));
    if (toggle) {
      const folderPathValue = toggle.dataset.folder;
      if (!toggle.classList.contains("expanded")) toggle.click();
      window.setTimeout(() => {
        const row = document.querySelector(`[data-folder="${CSS.escape(folderPathValue)}"].tree-folder-toggle`);
        row?.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 100);
    }
  }, 100);
}

async function handleRoomSwitch() {
  if (!window.buddyChatyUser) {
    showToast("Sign in before switching rooms.");
    return;
  }
  const entered = window.prompt("Enter a room ID (BC-XXXX)");
  if (!entered) return;
  try {
    await enterRoom(entered.toUpperCase());
  } catch (error) {
    showToast(error.message || "Unable to switch rooms");
  }
}

function wireUi() {
  setupFileTreeInteractions();
  setupUploadPickers();

  onUploadQueueChanged((queue) => {
    const container = document.getElementById("uploadQueue");
    if (!container) return;
    if (!queue.length) {
      container.innerHTML = "";
      container.hidden = true;
      return;
    }
    container.hidden = false;
    container.innerHTML = queue.map((item) => `
      <div class="upload-row">
        <div class="upload-row-heading">
          <span>${escapeHtml(item.folderPath ? `${item.folderPath}/${item.name}` : item.name)}</span>
          <strong>${item.status === "completed" ? "Done" : item.status === "error" ? "Error" : `${Math.round(item.progress * 100)}%`}</strong>
        </div>
        <div class="upload-progress"><span style="width:${Math.round(item.progress * 100)}%"></span></div>
        ${item.error ? `<small class="upload-error">${escapeHtml(item.error.message || "Upload failed")}</small>` : ""}
      </div>
    `).join("");
  });

  const profileTrigger = document.getElementById("profileTrigger");
  const profileMenu = document.getElementById("profileMenu");
  profileTrigger?.addEventListener("click", (event) => {
    event.stopPropagation();
    const opening = profileMenu?.hidden;
    if (profileMenu) profileMenu.hidden = !opening;
    profileTrigger.setAttribute("aria-expanded", String(Boolean(opening)));
  });
  document.addEventListener("pointerdown", (event) => {
    if (!event.target.closest(".user-badge")) {
      if (profileMenu) profileMenu.hidden = true;
      profileTrigger?.setAttribute("aria-expanded", "false");
    }
  });

  const editProfileModal = document.getElementById("editProfileModal");
  const openProfileModal = () => {
    if (!window.buddyChatyUser) {
      showToast("Sign in to edit your profile.");
      return;
    }
    const user = window.buddyChatyUser;
    document.getElementById("profileFullName").value = user.displayName || "";
    document.getElementById("profileEmailInput").value = user.email || "";
    document.getElementById("profileUsername").value =
      window.buddyChatyProfile?.username
      || document.getElementById("profileUsername").value
      || (user.email ? user.email.split("@")[0] : "");
    document.getElementById("profileRole").value = "Workspace Member";
    document.getElementById("profileTheme").value =
      window.buddyChatyProfile?.theme === "dark" ? "dark" : "light";
    const googleOnly = user.providerData?.every((provider) =>
      provider.providerId === "google.com"
    );
    document.getElementById("passwordProviderNote").textContent = googleOnly
      ? "Google accounts manage password security through Google."
      : "Password changes can be completed through account security.";
    const preview = document.getElementById("profilePhotoPreview");
    const initials = document.getElementById("profilePhotoInitials");
    if (user.photoURL) {
      preview.src = user.photoURL;
      preview.hidden = false;
      initials.hidden = true;
    } else {
      preview.hidden = true;
      initials.hidden = false;
      initials.textContent = (user.displayName || user.email || "U")
        .split(/\s+/)
        .map((part) => part[0])
        .join("")
        .slice(0, 2)
        .toUpperCase();
    }
    if (profileMenu) profileMenu.hidden = true;
    editProfileModal.hidden = false;
  };
  document.getElementById("editProfileButton")?.addEventListener("click", openProfileModal);
  document.getElementById("settingsButton")?.addEventListener("click", openProfileModal);
  document.getElementById("appearanceButton")?.addEventListener("click", openProfileModal);
  document.getElementById("helpButton")?.addEventListener("click", (event) => {
    event.stopPropagation();
    if (profileMenu) profileMenu.hidden = true;
    showToast("Help & Support: support is available in the BuddyChaty workspace.");
  });
  document.getElementById("aboutButton")?.addEventListener("click", (event) => {
    event.stopPropagation();
    if (profileMenu) profileMenu.hidden = true;
    showToast("BuddyChaty — private real-time chat and file sharing.");
  });
  profileMenu?.addEventListener("pointerdown", (event) => {
    event.stopPropagation();
  });
  const closeProfileModal = () => {
    editProfileModal.hidden = true;
  };
  document.getElementById("closeProfileModal")?.addEventListener("click", closeProfileModal);
  document.getElementById("cancelProfileEdit")?.addEventListener("click", closeProfileModal);
  editProfileModal?.addEventListener("click", (event) => {
    if (event.target === editProfileModal) closeProfileModal();
  });
  document.getElementById("profilePhotoInput")?.addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const preview = document.getElementById("profilePhotoPreview");
    preview.src = URL.createObjectURL(file);
    preview.hidden = false;
    document.getElementById("profilePhotoInitials").hidden = true;
  });
  document.getElementById("editProfileForm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const photoFile = document.getElementById("profilePhotoInput").files?.[0] || null;
    const saveButton = document.getElementById("saveProfileButton");
    if (saveButton) {
      saveButton.disabled = true;
      saveButton.textContent = "Saving...";
    }
    try {
      const result = await updateCurrentUserProfile({
        displayName: document.getElementById("profileFullName").value,
        username: document.getElementById("profileUsername").value,
        theme: document.getElementById("profileTheme").value,
        photoFile
      });
      window.buddyChatyProfile = {
        ...(window.buddyChatyProfile || {}),
        displayName: document.getElementById("profileFullName").value,
        username: document.getElementById("profileUsername").value,
        theme: document.getElementById("profileTheme").value,
        role: "Workspace Member"
      };
      closeProfileModal();
      document.documentElement.dataset.theme =
        document.getElementById("profileTheme").value;
      document.getElementById("profileName").textContent =
        document.getElementById("profileFullName").value;
      showToast(result?.photoUploadWarning || "Profile updated successfully");
    } catch (error) {
      showToast(error.message || "Unable to update profile");
    } finally {
      if (saveButton) {
        saveButton.disabled = false;
        saveButton.textContent = "Save Changes";
      }
    }
  });
  document.getElementById("signOut")?.addEventListener("click", async () => {
    try {
      await signOutUser();
      if (profileMenu) profileMenu.hidden = true;
      showToast("Signed out");
    } catch (error) {
      showToast(error.message || "Unable to sign out");
    }
  });

  document.querySelectorAll("[data-mobile-tab]").forEach((button) => {
    button.addEventListener("click", () => setMobileTab(button.dataset.mobileTab));
  });

  document.getElementById("roomPill")?.addEventListener("click", async () => {
    if (!activeRoomId) return;
    try {
      await navigator.clipboard.writeText(activeRoomId);
      showToast(`Copied ${activeRoomId}`);
    } catch {
      showToast(activeRoomId);
    }
  });
  document.getElementById("roomPill")?.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    handleRoomSwitch();
  });
  document.getElementById("roomPill")?.addEventListener("dblclick", (event) => {
    event.preventDefault();
    handleRoomSwitch();
  });

  document.querySelector(".attach-button")?.addEventListener("click", () => {
    document.getElementById("fileInput")?.click();
  });

  document.getElementById("messageForm")?.addEventListener("submit", async (event) => {
    event.preventEventDefault?.();
    event.preventDefault();
    if (!activeRoomId) {
      showToast("Join a room before sending messages.");
      return;
    }
    const input = document.getElementById("messageInput");
    const text = input.value.trim();
    if (!text) return;
    try {
      await sendMessage(activeRoomId, text);
      input.value = "";
    } catch (error) {
      showToast(error.message);
    }
  });

  document.getElementById("fileSearch")?.addEventListener("input", (event) => {
    setFileSearch(event.target.value);
  });

  document.querySelectorAll("[data-file-filter]").forEach((button) => {
    button.addEventListener("click", () => {
      document.querySelectorAll("[data-file-filter]").forEach((item) => item.classList.remove("active"));
      button.classList.add("active");
      setFileFilter(button.dataset.fileFilter);
    });
  });

  document.getElementById("desktopDownload")?.addEventListener("click", async () => {
    try {
      await downloadSelectedFiles();
      clearFileSelection();
    } catch (error) {
      showToast(error.message);
    }
  });

  document.getElementById("mobileDownload")?.addEventListener("click", async () => {
    try {
      await downloadSelectedFiles();
      clearFileSelection();
    } catch (error) {
      showToast(error.message);
    }
  });

  document.addEventListener("click", (event) => {
    const viewButton = event.target.closest("[data-view-file]");
    if (viewButton) {
      setMobileTab("files");
      highlightFolder(viewButton.dataset.folderPath);
    }
  });

  window.addEventListener("buddychaty:upload-change", (event) => {
    if (event.detail.reason !== "staged" || uploadStarterPending) return;
    uploadStarterPending = true;
    window.setTimeout(() => {
      uploadStarterPending = false;
      startUploadQueue(activeRoomId).catch((error) => showToast(error.message));
    }, 100);
  });

  window.addEventListener("buddychaty:auth-error", (event) => {
    renderAuthError(event.detail);
  });
  window.addEventListener("buddychaty:room-error", (event) => {
    showToast(event.detail?.message || "Room error");
  });
  window.addEventListener("buddychaty:chat-error", (event) => {
    showToast(event.detail?.message || "Chat error");
  });
  window.addEventListener("buddychaty:file-error", (event) => {
    showToast(event.detail?.message || "File error");
  });
  window.addEventListener("buddychaty:upload-error", (event) => {
    showToast(event.detail?.message || "Upload error");
  });

  document.getElementById("authRedirectFallback")?.addEventListener("click", () => {
    signInWithGoogleRedirect().catch((error) => showToast(error.message || "Redirect sign-in failed."));
  });
  document.getElementById("authPopupFallback")?.addEventListener("click", () => {
    signInWithGooglePopup().catch((error) => showToast(error.message || "Popup sign-in failed."));
  });
  document.getElementById("dismissAuthError")?.addEventListener("click", () => {
    document.getElementById("authErrorBanner").hidden = true;
  });

  const hostWarning = getAuthHostWarning();
  if (hostWarning) {
    const startupNotice = document.getElementById("authStartupNotice");
    if (startupNotice) {
      startupNotice.textContent = hostWarning;
      startupNotice.hidden = false;
    }
    renderAuthError({
      code: "auth/unauthorized-domain",
      message: hostWarning,
      guidance: "Open the production domain or authorize this preview hostname in Firebase Auth.",
      operation: "host-check"
    });
  }
}

onRoomPresenceChanged(renderPresence);
onFileSelectionChanged((selected) => {
  const size = selected.reduce((total, file) => total + Number(file.size || 0), 0);
  const count = selected.length;
  const summary = document.getElementById("desktopSelectionSummary");
  const desktopDownload = document.getElementById("desktopDownload");
  const mobileDownload = document.getElementById("mobileDownload");
  const mobileCount = document.getElementById("mobileDownloadCount");
  if (summary) {
    summary.textContent = `${count} item${count === 1 ? "" : "s"} selected${size ? ` · ${formatSize(size)}` : ""}`;
  }
  if (desktopDownload) desktopDownload.disabled = count === 0;
  if (mobileDownload) mobileDownload.disabled = count === 0;
  if (mobileCount) mobileCount.textContent = String(count);
});

window.addEventListener("buddychaty:file-selection", (event) => {
  const visibleCount = event.detail?.visibleCount ?? getVisibleFileCount();
  const mobileFileCount = document.getElementById("mobileFileCount");
  if (mobileFileCount) mobileFileCount.textContent = String(visibleCount);
});

async function handleAuthStateChange(user) {
  window.buddyChatyUser = user;
  if (user) {
    try {
      const profileSnapshot = await getDoc(doc(db, "users", user.uid));
      window.buddyChatyProfile = profileSnapshot.exists() ? profileSnapshot.data() : null;
      if (window.buddyChatyProfile?.displayName) {
        document.getElementById("profileName").textContent = window.buddyChatyProfile.displayName;
        window.buddyChatyUser = {
          ...user,
          uid: user.uid,
          displayName: window.buddyChatyProfile.displayName
        };
      }
      const syncedPhotoURL =
        window.buddyChatyProfile?.photoURL
        || user.photoURL
        || "";
      const headerAvatar = document.getElementById("userAvatar");
      const menuAvatar = document.getElementById("menuAvatar");
      const headerInitials = document.getElementById("profileInitials");
      const menuInitials = document.getElementById("menuInitials");
      [headerAvatar, menuAvatar].forEach((avatar) => {
        if (!avatar) return;
        if (syncedPhotoURL) {
          avatar.src = syncedPhotoURL;
          avatar.hidden = false;
        } else {
          avatar.hidden = true;
        }
      });
      if (!syncedPhotoURL) {
        if (headerInitials) headerInitials.hidden = false;
        if (menuInitials) menuInitials.hidden = false;
      } else {
        if (headerInitials) headerInitials.hidden = true;
        if (menuInitials) menuInitials.hidden = true;
      }
      if (window.buddyChatyProfile?.theme) {
        document.documentElement.dataset.theme = window.buddyChatyProfile.theme;
      }
    } catch (error) {
      console.error("[BuddyChaty] Signed-in profile could not be synchronized", error);
      window.buddyChatyProfile = null;
      showToast(`Signed in, but profile details could not be loaded${error?.code ? ` (${error.code})` : ""}.`);
    }
    await ensureDefaultRoom();
  } else {
    document.getElementById("userBadge")?.setAttribute("hidden", "");
    const googleSignIn = document.getElementById("googleSignIn");
    if (googleSignIn) googleSignIn.hidden = false;
    activeRoomId = null;
    unsubscribeChat();
    unsubscribeFileTree();
    await leaveRoom().catch(() => {});
  }
}

onAuthUserChanged((user) => {
  handleAuthStateChange(user).catch((error) => {
    console.error("[BuddyChaty] Could not initialize the signed-in workspace", error);
    showToast(`Signed in, but the workspace could not be initialized${error?.code ? ` (${error.code})` : ""}.`);
  });
});

wireUi();