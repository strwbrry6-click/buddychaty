import {
  getAuthHostWarning,
  onAuthUserChanged,
  signOutUser,
  updateCurrentUserProfile
} from "./auth.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { db } from "./firebase-config.js";
import {
  joinRoom,
  leaveRoom,
  onRoomPresenceChanged
} from "./rooms.js";
import {
  createDirectChat,
  reconnectFirestore,
  sendDirectMessage,
  sendMessage,
  subscribeToDirectChats,
  subscribeToDirectMessages,
  subscribeToMessages,
  unsubscribeChat,
  unsubscribeDirectChats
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

const PROFILE_SYNC_TIMEOUT_MS = 4000;
let activeRoomId = null;
let activeConversation = null;
let directChats = [];
let recentRoomIds = [];
let roomJoinInProgress = false;
let directChatCreateInProgress = false;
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
  banner.hidden = false;
}

function getRecentRooms() {
  try {
    const stored = JSON.parse(localStorage.getItem("buddychaty_recent_rooms") || "[]");
    const rooms = Array.isArray(stored) ? stored : [];
    const previousRoom = localStorage.getItem("buddychaty_room");
    return [...new Set([...(previousRoom ? [previousRoom] : []), ...rooms])]
      .filter((room) => /^BC-\d{4}$/i.test(room))
      .slice(0, 30);
  } catch (error) {
    console.warn("[BuddyChaty] Could not read recent rooms", error);
    return [];
  }
}

function saveRoom(roomId) {
  recentRoomIds = [roomId, ...recentRoomIds.filter((item) => item !== roomId)].slice(0, 30);
  try {
    localStorage.setItem("buddychaty_room", roomId);
    localStorage.setItem("buddychaty_recent_rooms", JSON.stringify(recentRoomIds));
  } catch (error) {
    console.warn("[BuddyChaty] Could not save recent rooms", error);
  }
  renderRecentChats();
}

function withTimeout(promise, timeoutMs, operation) {
  let timeoutId;
  const timeout = new Promise((resolve, reject) => {
    timeoutId = window.setTimeout(() => {
      reject(Object.assign(new Error(`${operation} timed out.`), { code: "app/timeout" }));
    }, timeoutMs);
  });
  setSyncStatus(navigator.onLine ? "online" : "offline", navigator.onLine ? "Online · Synced" : "Offline · Changes may not sync");
  return Promise.race([promise, timeout]).finally(() => window.clearTimeout(timeoutId));
}

function profileCacheKey(uid) {
  return `buddychaty_profile_${uid}`;
}

function readCachedProfile(uid) {
  try {
    const stored = localStorage.getItem(profileCacheKey(uid));
    if (!stored) return null;
    const parsed = JSON.parse(stored);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch (error) {
    console.warn("[BuddyChaty] Could not read the local profile cache", error);
    return null;
  }
}

function writeCachedProfile(uid, profile) {
  try {
    localStorage.setItem(profileCacheKey(uid), JSON.stringify(profile));
    return true;
  } catch (error) {
    console.warn("[BuddyChaty] Could not save the local profile cache", error);
    return false;
  }
}

function applyProfileToUi(user, profile) {
  const displayName = profile?.displayName || user.displayName || user.email || "User";
  const photoURL = profile?.photoURL || user.photoURL || "";
  const initials = displayName
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase() || "U";

  window.buddyChatyProfile = profile || null;
  window.buddyChatyUser = { ...user, displayName };
  document.getElementById("profileName").textContent = displayName;
  document.getElementById("profileEmail").textContent = user.email || "Signed in";
  document.documentElement.dataset.theme = profile?.theme === "dark" ? "dark" : "light";
  const appearanceState = document.getElementById("appearanceState");
  if (appearanceState) {
    appearanceState.textContent = profile?.theme === "dark" ? "Dark" : "Light";
  }

  [
    [document.getElementById("userAvatar"), document.getElementById("profileInitials")],
    [document.getElementById("menuAvatar"), document.getElementById("menuInitials")]
  ].forEach(([avatar, fallback]) => {
    if (!avatar || !fallback) return;
    fallback.textContent = initials;
    if (!photoURL) {
      avatar.hidden = true;
      fallback.hidden = false;
      return;
    }
    avatar.onerror = () => {
      avatar.hidden = true;
      fallback.hidden = false;
    };
    avatar.src = photoURL;
    avatar.hidden = false;
    fallback.hidden = true;
  });
}

function setRoomPill(label, title) {
  const pill = document.getElementById("roomPill");
  const roomLabel = document.getElementById("roomLabel");
  const roomCode = String(label).match(/^Room:\s*(BC-\d{4})$/i)?.[1];
  if (roomLabel) {
    roomLabel.textContent = roomCode && window.matchMedia("(max-width: 767px)").matches
      ? roomCode
      : label;
  }
  if (pill) {
    pill.hidden = !label;
    pill.title = title;
    pill.setAttribute("aria-label", title);
  }
}

function setSyncStatus(state, message) {
  const footer = document.querySelector(".sync-footer");
  const status = document.getElementById("syncStatus");
  const reconnect = document.getElementById("reconnectButton");
  if (!footer || !status || !reconnect) return;
  footer.classList.toggle("offline", state === "offline");
  footer.classList.toggle("reconnecting", state === "reconnecting");
  status.classList.toggle("pending", state === "pending" || state === "reconnecting");
  status.lastChild.textContent = ` ${message}`;
  reconnect.hidden = state === "online";
}

function syncProfileInBackground(user, profile, photoFile = null, silentSuccess = false) {
  const syncPromise = updateCurrentUserProfile({
    displayName: profile.displayName,
    username: profile.username || "",
    theme: profile.theme || "light",
    photoFile
  }).then((result) => {
    if (window.buddyChatyUser?.uid === user.uid) {
      applyProfileToUi(user, profile);
    }
    if (result.syncWarning) {
      throw Object.assign(new Error(result.syncWarning), { code: "profile/sync-partial" });
    }

    const syncedProfile = { ...profile, syncPending: false };
    writeCachedProfile(user.uid, syncedProfile);
    if (window.buddyChatyUser?.uid === user.uid) {
      applyProfileToUi(user, syncedProfile);
    }
    return result;
  });

  void withTimeout(syncPromise, PROFILE_SYNC_TIMEOUT_MS, "Profile cloud sync")
    .then((result) => {
      if (!silentSuccess) {
        showToast(result.photoUploadWarning || "Profile saved and synced.");
      }
    })
    .catch((error) => {
      console.error("[BuddyChaty] Profile saved locally; cloud sync is pending", error);
      if (error?.code === "unavailable" || error?.code === "app/timeout" || !navigator.onLine) {
        setSyncStatus("offline", "Cloud profile sync pending · reconnect");
      }
      showToast("Profile saved on this device. Cloud sync is pending; reconnect to sync.");
    });
}

async function syncProfileFromFirestore(user) {
  try {
    const snapshot = await withTimeout(
      getDoc(doc(db, "users", user.uid)),
      PROFILE_SYNC_TIMEOUT_MS,
      "Profile lookup"
    );
    if (!snapshot.exists()) return;

    const cloudProfile = snapshot.data();
    const cachedProfile = readCachedProfile(user.uid);
    const profile = cachedProfile?.syncPending
      ? { ...cloudProfile, ...cachedProfile }
      : { ...cachedProfile, ...cloudProfile, syncPending: false };
    writeCachedProfile(user.uid, profile);
    if (window.buddyChatyUser?.uid === user.uid) {
      applyProfileToUi(user, profile);
    }
  } catch (error) {
    console.error("[BuddyChaty] Signed-in profile could not be synchronized", error);
    if (error?.code === "unavailable" || error?.code === "app/timeout" || !navigator.onLine) {
      setSyncStatus("offline", "Cloud profile sync pending · reconnect");
    }
    showToast("Profile is using the local account details while offline.");
  }
}

function formatTime(timestamp) {
  try {
    const date = timestamp instanceof Date
      ? timestamp
      : timestamp?.toDate
        ? timestamp.toDate()
        : new Date(timestamp?.seconds ? timestamp.seconds * 1000 : timestamp || Date.now());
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

function directChatPeer(chat) {
  const ownEmail = String(window.buddyChatyUser?.email || "").toLowerCase();
  const peerEmail = (chat.memberEmails || []).find((email) => email !== ownEmail) || chat.peerEmail || "";
  const profile = (chat.memberProfiles || []).find((member) => member.email === peerEmail) || {};
  return {
    email: peerEmail,
    name: profile.displayName || chat.peerName || peerEmail || "Direct chat",
    photoURL: profile.photoURL || ""
  };
}

function renderRecentChats() {
  const list = document.getElementById("recentChatsList");
  if (!list) return;
  const search = document.getElementById("chatSearch")?.value.trim().toLowerCase() || "";
  const rooms = recentRoomIds.map((id) => ({
    type: "room",
    id,
    name: `Room ${id}`,
    subtitle: "Group chat",
    updatedAt: 0
  }));
  const directs = directChats.map((chat) => {
    const peer = directChatPeer(chat);
    return {
      type: "direct",
      id: chat.id,
      name: peer.name,
      subtitle: chat.lastMessage || peer.email,
      email: peer.email,
      photoURL: peer.photoURL,
      updatedAt: chat.updatedAt?.toMillis?.() || 0,
      updatedAtValue: chat.updatedAt
    };
  });
  const conversations = [...rooms, ...directs]
    .filter((conversation) => `${conversation.name} ${conversation.subtitle}`.toLowerCase().includes(search))
    .sort((first, second) => second.updatedAt - first.updatedAt);

  if (!conversations.length) {
    list.innerHTML = `<div class="recent-chats-empty">${search ? "No matching chats." : "No recent chats yet. Join a room or start a direct chat."}</div>`;
    return;
  }

  list.innerHTML = conversations.map((conversation) => {
    const active = activeConversation?.type === conversation.type
      && activeConversation.id === conversation.id;
    const initials = conversation.name.split(/\s+/).filter(Boolean).map((part) => part[0]).join("").slice(0, 2).toUpperCase();
    const avatar = conversation.photoURL
      ? `<img src="${escapeHtml(conversation.photoURL)}" alt="">`
      : `<span>${escapeHtml(conversation.type === "room" ? "♧" : initials || "D")}</span>`;
    return `
      <button type="button" class="recent-chat-item${active ? " active" : ""}"
        data-conversation-type="${conversation.type}"
        data-conversation-id="${escapeHtml(conversation.id)}"
        data-conversation-name="${escapeHtml(conversation.name)}"
        data-conversation-email="${escapeHtml(conversation.email || "")}">
        <span class="recent-chat-avatar">${avatar}</span>
        <span class="recent-chat-copy"><strong>${escapeHtml(conversation.name)}</strong><small>${escapeHtml(conversation.subtitle)}</small></span>
        ${conversation.updatedAtValue ? `<time class="recent-chat-time">${escapeHtml(formatTime(conversation.updatedAtValue))}</time>` : ""}
      </button>
    `;
  }).join("");
}

function setConversationHeader(name, onlineCount, avatarText, photoURL = "") {
  document.getElementById("chatTitle").textContent = name;
  const status = document.getElementById("onlineStatus");
  document.getElementById("onlineCount").textContent = onlineCount ?? "";
  status.hidden = onlineCount == null;
  const avatar = document.getElementById("conversationAvatar");
  avatar.replaceChildren();
  if (photoURL) {
    const image = document.createElement("img");
    image.src = photoURL;
    image.alt = "";
    image.onerror = () => { avatar.textContent = avatarText; };
    avatar.append(image);
  } else {
    avatar.textContent = avatarText;
  }
}

async function openRoomConversation(roomId, name = `Room ${roomId}`) {
  const target = String(roomId || "").trim().toUpperCase();
  if (!/^BC-\d{4}$/.test(target)) throw new Error("Room code must use the format BC-XXXX.");
  if (roomJoinInProgress) throw new Error("A room connection is already in progress.");
  roomJoinInProgress = true;
  setRoomPill(`Joining ${target}…`, `Connecting to ${target}`);
  try {
    await joinRoom(target);
    activeRoomId = target;
    activeConversation = { type: "room", id: target, name };
    setRoomPill(`Room: ${target}`, `Room: ${target} · click to copy`);
    saveRoom(target);
    subscribeToMessages(target, renderMessages);
    subscribeToFileTree(target);
    setConversationHeader(name, document.getElementById("onlineCount").textContent || "0", "♧");
    showActiveConversation();
    setSyncStatus("online", "Room connected");
    return target;
  } catch (error) {
    if (error?.code === "unavailable" || !navigator.onLine) {
      setSyncStatus("offline", "Offline · Changes may not sync");
    }
    setRoomPill(
      activeRoomId ? `Room: ${activeRoomId}` : "",
      activeRoomId ? `Room: ${activeRoomId} · click to copy` : "Join a room to see its room code here"
    );
    throw error;
  } finally {
    roomJoinInProgress = false;
  }
}

async function openDirectConversation(chat) {
  const ownEmail = String(window.buddyChatyUser?.email || "").toLowerCase();
  const peerEmail = (chat.memberEmails || []).find((email) => email !== ownEmail) || chat.peerEmail || "";
  const peerProfile = (chat.memberProfiles || []).find((member) => member.email === peerEmail) || {};
  const name = peerProfile.displayName || chat.peerName || peerEmail || "Direct chat";
  if (activeRoomId) {
    await leaveRoom();
    activeRoomId = null;
    unsubscribeFileTree();
  }
  activeConversation = {
    type: "direct",
    id: chat.id,
    name,
    email: peerEmail,
    photoURL: peerProfile.photoURL || ""
  };
  document.getElementById("roomPill").hidden = true;
  const initials = name.split(/\s+/).filter(Boolean).map((part) => part[0]).join("").slice(0, 2).toUpperCase();
  setConversationHeader(name, null, initials, activeConversation.photoURL);
  subscribeToDirectMessages(chat.id, renderMessages);
  showActiveConversation();
}

function showActiveConversation() {
  setMobileTab("chat");
  document.body.classList.remove("mobile-chat-list-active");
  document.getElementById("chatPane").classList.remove("mobile-hidden", "no-conversation");
  renderRecentChats();
}

function renderMessages(messages) {
  const list = document.getElementById("messageList");
  if (!list) return;
  if (!messages.length) {
    list.innerHTML = `<div class="empty-conversation"><strong>Start the conversation.</strong><span>Messages are shared with this chat in real time.</span></div>`;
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
          ${message.deliveryStatus ? `<div class="message-delivery-status">${message.deliveryStatus === "failed" ? "Not sent · tap to retry" : "Sending…"}</div>` : ""}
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
  return openRoomConversation(roomId);
}

function setMobileTab(tab) {
  const chatPane = document.getElementById("chatPane");
  const filesPane = document.getElementById("filesPane");
  document.body.classList.toggle("mobile-files-active", tab === "files");
  if (tab === "files") {
    document.body.classList.remove("mobile-chat-list-active");
  } else {
    document.body.classList.toggle("mobile-chat-list-active", !activeConversation);
  }
  document.querySelectorAll("[data-mobile-tab]").forEach((button) => {
    button.classList.toggle("active", button.dataset.mobileTab === tab);
  });
  chatPane.classList.toggle("mobile-hidden", tab !== "chat" || !activeConversation);
  chatPane.classList.toggle("no-conversation", !activeConversation);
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

function wireUi() {
  setupFileTreeInteractions();
  setupUploadPickers();
  recentRoomIds = getRecentRooms();
  renderRecentChats();
  window.addEventListener("resize", () => {
    if (activeRoomId) {
      setRoomPill(`Room: ${activeRoomId}`, `Room: ${activeRoomId} · click to copy`);
    }
  });

  const joinRoomModal = document.getElementById("joinRoomModal");
  const newChatModal = document.getElementById("newChatModal");
  const joinRoomError = document.getElementById("joinRoomError");
  const newChatError = document.getElementById("newChatError");
  const openModal = (modal) => {
    if (!window.buddyChatyUser) {
      showToast("Sign in before starting a chat.");
      return;
    }
    modal.hidden = false;
    modal.querySelector("input")?.focus();
  };
  const closeModal = (modal) => {
    modal.hidden = true;
  };

  document.getElementById("openJoinRoom")?.addEventListener("click", () => openModal(joinRoomModal));
  document.getElementById("newChatButton")?.addEventListener("click", () => openModal(newChatModal));
  document.getElementById("newChatButtonWide")?.addEventListener("click", () => openModal(newChatModal));
  document.querySelectorAll("[data-close-modal]").forEach((button) => {
    button.addEventListener("click", () => closeModal(document.getElementById(button.dataset.closeModal)));
  });
  [joinRoomModal, newChatModal].forEach((modal) => {
    modal.addEventListener("click", (event) => {
      if (event.target === modal) closeModal(modal);
    });
  });

  document.getElementById("joinRoomForm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (roomJoinInProgress) return;
    const input = document.getElementById("joinRoomCode");
    const roomCode = input.value.trim().toUpperCase();
    input.value = roomCode;
    joinRoomError.hidden = true;
    if (!roomCode) {
      joinRoomError.textContent = "Enter a room code.";
      joinRoomError.hidden = false;
      input.focus();
      return;
    }
    if (!/^BC-\d{4}$/.test(roomCode)) {
      joinRoomError.textContent = "Room codes must use the format BC-XXXX.";
      joinRoomError.hidden = false;
      input.focus();
      return;
    }

    const button = document.getElementById("joinRoomSubmit");
    button.disabled = true;
    button.textContent = "Joining…";
    try {
      await openRoomConversation(roomCode);
      closeModal(joinRoomModal);
      input.value = "";
    } catch (error) {
      console.error(`[BuddyChaty] Failed to join room ${roomCode}`, error);
      joinRoomError.textContent = error.code === "unavailable"
        ? "You're offline. Reconnect and try joining again."
        : error.message || "Couldn't join this room.";
      joinRoomError.hidden = false;
    } finally {
      button.disabled = false;
      button.textContent = "Join Room";
    }
  });

  document.getElementById("newChatForm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (directChatCreateInProgress) return;
    const email = document.getElementById("newChatEmail").value.trim();
    newChatError.hidden = true;
    if (!email) {
      newChatError.textContent = "Enter an email address.";
      newChatError.hidden = false;
      return;
    }
    directChatCreateInProgress = true;
    const button = document.getElementById("newChatSubmit");
    button.disabled = true;
    button.textContent = "Starting…";
    try {
      const chat = await createDirectChat(email);
      directChats = [chat, ...directChats.filter((item) => item.id !== chat.id)];
      renderRecentChats();
      await openDirectConversation(chat);
      closeModal(newChatModal);
      document.getElementById("newChatEmail").value = "";
    } catch (error) {
      console.error("[BuddyChaty] Could not start direct chat", error);
      newChatError.textContent = error.code === "unavailable"
        ? "You're offline. Reconnect and try again."
        : error.message || "Couldn't start this chat.";
      newChatError.hidden = false;
    } finally {
      directChatCreateInProgress = false;
      button.disabled = false;
      button.textContent = "Start Chat";
    }
  });

  document.getElementById("recentChatsList")?.addEventListener("click", (event) => {
    const item = event.target.closest("[data-conversation-type]");
    if (!item) return;
    if (item.dataset.conversationType === "room") {
      enterRoom(item.dataset.conversationId).catch((error) => {
        console.error("[BuddyChaty] Could not open recent room", error);
        showToast(error.code === "unavailable"
          ? "You're offline. Reconnect before opening this room."
          : error.message || "Couldn't open this room.");
      });
      return;
    }
    const chat = directChats.find((candidate) => candidate.id === item.dataset.conversationId)
      || {
        id: item.dataset.conversationId,
        peerEmail: item.dataset.conversationEmail,
        peerName: item.dataset.conversationName,
        memberEmails: [window.buddyChatyUser?.email, item.dataset.conversationEmail].filter(Boolean)
      };
    openDirectConversation(chat).catch((error) => showToast(error.message || "Couldn't open this chat."));
  });
  document.getElementById("chatSearch")?.addEventListener("input", renderRecentChats);
  document.getElementById("backToChats")?.addEventListener("click", () => {
    activeConversation = null;
    unsubscribeChat();
    document.getElementById("chatPane").classList.add("no-conversation");
    setMobileTab("chat");
    renderRecentChats();
  });
  document.querySelectorAll("[data-sidebar-nav]").forEach((button) => {
    button.addEventListener("click", () => {
      document.querySelectorAll("[data-sidebar-nav]").forEach((nav) => nav.classList.toggle("active", nav === button));
      if (button.dataset.sidebarNav === "files") {
        setMobileTab("files");
        document.getElementById("filesPane").scrollIntoView({ block: "nearest" });
      } else {
        setMobileTab("chat");
      }
    });
  });
  document.getElementById("reconnectButton")?.addEventListener("click", async () => {
    setSyncStatus("reconnecting", "Reconnecting…");
    try {
      await reconnectFirestore();
      if (activeConversation?.type === "room") await enterRoom(activeConversation.id);
      if (activeConversation?.type === "direct") {
        subscribeToDirectMessages(activeConversation.id, renderMessages);
      }
      setSyncStatus("online", "Online · Synced");
    } catch (error) {
      console.error("[BuddyChaty] Manual reconnect failed", error);
      setSyncStatus("offline", "Offline · Reconnect failed");
      showToast(error.message || "Couldn't reconnect.");
    }
  });
  window.addEventListener("offline", () => setSyncStatus("offline", "Offline · Changes may not sync"));
  window.addEventListener("online", () => setSyncStatus("pending", "Online · Syncing"));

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
  document.getElementById("appearanceButton")?.addEventListener("click", () => {
    const user = window.buddyChatyUser;
    if (!user) {
      showToast("Sign in before changing appearance.");
      return;
    }
    if (profileMenu) profileMenu.hidden = true;
    const theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    const profile = {
      ...(window.buddyChatyProfile || {}),
      displayName: user.displayName || user.email || "User",
      username: window.buddyChatyProfile?.username || "",
      theme,
      role: "Workspace Member",
      photoURL: user.photoURL || window.buddyChatyProfile?.photoURL || null,
      syncPending: true
    };
    writeCachedProfile(user.uid, profile);
    applyProfileToUi(user, profile);
    document.getElementById("appearanceState").textContent = theme === "dark" ? "Dark" : "Light";
    showToast(`Appearance set to ${theme}.`);
    syncProfileInBackground(user, profile, null, true);
  });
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
    const user = window.buddyChatyUser;
    if (saveButton) {
      saveButton.disabled = true;
      saveButton.textContent = "Saving...";
    }
    try {
      if (!user) throw new Error("Sign in before editing your profile.");
      const localProfile = {
        ...(window.buddyChatyProfile || {}),
        displayName: document.getElementById("profileFullName").value.trim(),
        username: document.getElementById("profileUsername").value.trim(),
        theme: document.getElementById("profileTheme").value,
        role: "Workspace Member"
      };
      localProfile.photoURL = user.photoURL || localProfile.photoURL || null;
      localProfile.syncPending = true;
      const locallySaved = writeCachedProfile(user.uid, localProfile);
      applyProfileToUi(user, localProfile);
      closeProfileModal();
      showToast(locallySaved
        ? "Profile saved on this device. Syncing to Firebase…"
        : "Profile updated for this session. Syncing to Firebase…");
      syncProfileInBackground(user, localProfile, photoFile);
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
  document.querySelector(".attach-button")?.addEventListener("click", () => {
    document.getElementById("fileInput")?.click();
  });

  document.getElementById("messageForm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!activeConversation) {
      showToast("Choose a chat or start a direct conversation before sending.");
      return;
    }
    const input = document.getElementById("messageInput");
    const text = input.value.trim();
    if (!text) return;
    try {
      const send = activeConversation.type === "direct"
        ? sendDirectMessage(activeConversation.id, text)
        : sendMessage(activeConversation.id, text);
      input.value = "";
      send.catch(() => {});
    } catch (error) {
      showToast(error.message || "Couldn't send message.");
    }
  });
  const emojiButton = document.getElementById("emojiButton");
  const emojiPicker = document.getElementById("emojiPicker");
  emojiButton?.addEventListener("click", (event) => {
    event.stopPropagation();
    emojiPicker.hidden = !emojiPicker.hidden;
    emojiButton.setAttribute("aria-expanded", String(!emojiPicker.hidden));
  });
  emojiPicker?.addEventListener("click", (event) => {
    const choice = event.target.closest("[data-emoji]");
    if (!choice) return;
    const input = document.getElementById("messageInput");
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? start;
    input.setRangeText(choice.dataset.emoji, start, end, "end");
    input.focus();
    emojiPicker.hidden = true;
    emojiButton.setAttribute("aria-expanded", "false");
  });
  document.addEventListener("pointerdown", (event) => {
    if (!emojiPicker?.contains(event.target) && event.target !== emojiButton) {
      emojiPicker.hidden = true;
      emojiButton?.setAttribute("aria-expanded", "false");
    }
  });
  document.getElementById("searchConversation")?.addEventListener("click", () => {
    document.getElementById("chatSearch")?.focus();
    showToast("Use Search chats to find a recent conversation.");
  });
  document.getElementById("conversationOptions")?.addEventListener("click", () => {
    showToast(activeConversation?.type === "room"
      ? `Group room ${activeConversation.id}`
      : "Private direct conversation");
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
    if (activeConversation?.type !== "room" || !activeRoomId) {
      showToast("Folder uploads are available in a joined room chat. Join a room first.");
      return;
    }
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
    const error = event.detail;
    if (error?.code === "unavailable" || !navigator.onLine) {
      setSyncStatus("offline", "Offline · Changes may not sync");
    }
    showToast(error?.message || "Room error");
  });
  window.addEventListener("buddychaty:chat-error", (event) => {
    const error = event.detail;
    if (error?.code === "unavailable" || !navigator.onLine) {
      setSyncStatus("offline", "Offline · Changes may not sync");
    }
    showToast(error?.message || "Chat error");
  });
  window.addEventListener("buddychaty:file-error", (event) => {
    showToast(event.detail?.message || "File error");
  });
  window.addEventListener("buddychaty:upload-error", (event) => {
    showToast(event.detail?.message || "Upload error");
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
    recentRoomIds = getRecentRooms();
    directChats = [];
    activeRoomId = null;
    activeConversation = null;
    const cachedProfile = readCachedProfile(user.uid);
    applyProfileToUi(user, cachedProfile);
    if (cachedProfile?.syncPending) {
      syncProfileInBackground(user, cachedProfile, null, true);
    } else {
      syncProfileFromFirestore(user);
    }
    subscribeToDirectChats((chats) => {
      directChats = chats;
      renderRecentChats();
      if (activeConversation?.type === "direct") {
        const refreshed = chats.find((chat) => chat.id === activeConversation.id);
        if (refreshed) {
          const peer = directChatPeer(refreshed);
          activeConversation.name = peer.name;
          activeConversation.photoURL = peer.photoURL;
          setConversationHeader(peer.name, null, peer.name.slice(0, 2).toUpperCase(), peer.photoURL);
        }
      }
    });
    setRoomPill("", "Join a room to see its room code here");
    unsubscribeChat();
    unsubscribeFileTree();
    renderPresence([]);
    document.getElementById("chatPane").classList.add("no-conversation");
    setConversationHeader("Your Chats", null, "BC");
    document.body.classList.add("mobile-chat-list-active");
    setMobileTab("chat");
    renderRecentChats();
  } else {
    document.getElementById("userBadge")?.setAttribute("hidden", "");
    const googleSignIn = document.getElementById("googleSignIn");
    if (googleSignIn) googleSignIn.hidden = false;
    activeRoomId = null;
    activeConversation = null;
    directChats = [];
    setRoomPill("", "Sign in before joining a room");
    unsubscribeChat();
    unsubscribeFileTree();
    unsubscribeDirectChats();
    renderPresence([]);
    await leaveRoom().catch(() => {});
    document.getElementById("chatPane").classList.add("no-conversation");
    setMobileTab("chat");
    renderRecentChats();
  }
}

onAuthUserChanged((user) => {
  handleAuthStateChange(user).catch((error) => {
    console.error("[BuddyChaty] Could not initialize the signed-in workspace", error);
    showToast(`Signed in, but the workspace could not be initialized${error?.code ? ` (${error.code})` : ""}.`);
  });
});

wireUi();