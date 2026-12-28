import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  onSnapshot,
  serverTimestamp,
  setDoc
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { auth, db } from "./firebase-config.js";

let activeRoomId = null;
let activePresenceRef = null;
let presenceHeartbeat = null;
const roomListeners = new Set();
const firestoreListeners = new Set();

function normalizeRoomId(roomId) {
  const normalized = String(roomId || "").trim().toUpperCase();
  const match = normalized.match(/^BC-(\d{4})$/);
  if (!match) {
    throw new Error("Room ID must use the format BC-XXXX.");
  }
  return normalized;
}

function requireUser() {
  if (!auth.currentUser) {
    throw new Error("Sign in before joining or creating a room.");
  }
  return auth.currentUser;
}

function randomRoomSuffix() {
  return String(Math.floor(1000 + Math.random() * 9000));
}

export function generateRoomId() {
  return `BC-${randomRoomSuffix()}`;
}

export function getActiveRoomId() {
  return activeRoomId;
}

export function onRoomPresenceChanged(callback) {
  if (typeof callback !== "function") {
    throw new TypeError("Presence callback must be a function");
  }
  roomListeners.add(callback);
  return () => roomListeners.delete(callback);
}

function notifyPresence(users) {
  roomListeners.forEach((callback) => callback(users));
  window.dispatchEvent(
    new CustomEvent("buddychaty:presence", {
      detail: users
    })
  );
}

async function ensureMember(roomId, user) {
  const memberRef = doc(db, "rooms", roomId, "members", user.uid);
  await setDoc(
    memberRef,
    {
      displayName: user.displayName || user.email || "User",
      photoURL: user.photoURL || null,
      joinedAt: serverTimestamp(),
      lastSeenAt: serverTimestamp()
    },
    { merge: true }
  );
  return memberRef;
}

async function setPresence(roomId, user) {
  const presenceRef = doc(db, "rooms", roomId, "presence", user.uid);
  activePresenceRef = presenceRef;

  await setDoc(presenceRef, {
    uid: user.uid,
    displayName: user.displayName || user.email || "User",
    photoURL: user.photoURL || null,
    online: true,
    updatedAt: serverTimestamp()
  });

  if (presenceHeartbeat) {
    window.clearInterval(presenceHeartbeat);
  }
  presenceHeartbeat = window.setInterval(async () => {
    if (!auth.currentUser || activeRoomId !== roomId) {
      return;
    }
    await setDoc(
      presenceRef,
      { online: true, updatedAt: serverTimestamp() },
      { merge: true }
    ).catch(() => {});
  }, 30000);

  return presenceRef;
}

export async function createRoom(preferredRoomId) {
  const user = requireUser();
  let roomId = preferredRoomId ? normalizeRoomId(preferredRoomId) : generateRoomId();

  while (await getDoc(doc(db, "rooms", roomId)).then((snapshot) => snapshot.exists())) {
    roomId = generateRoomId();
  }

  await setDoc(doc(db, "rooms", roomId), {
    roomId,
    ownerUid: user.uid,
    createdAt: serverTimestamp()
  });
  await ensureMember(roomId, user);
  await joinRoom(roomId);
  return roomId;
}

export async function joinRoom(roomId) {
  const user = requireUser();
  const normalizedRoomId = normalizeRoomId(roomId);
  const roomSnapshot = await getDoc(doc(db, "rooms", normalizedRoomId));

  if (!roomSnapshot.exists()) {
    throw new Error(`Room ${normalizedRoomId} does not exist.`);
  }

  await leaveRoom();
  await ensureMember(normalizedRoomId, user);
  await setPresence(normalizedRoomId, user);

  activeRoomId = normalizedRoomId;

  const unsubscribe = onSnapshot(
    collection(db, "rooms", normalizedRoomId, "presence"),
    (snapshot) => {
      const users = snapshot.docs
        .map((presenceDoc) => ({ id: presenceDoc.id, ...presenceDoc.data() }))
        .filter((presence) => presence.online);
      notifyPresence(users);
    },
    (error) => {
      window.dispatchEvent(
        new CustomEvent("buddychaty:room-error", {
          detail: error
        })
      );
    }
  );

  firestoreListeners.add(unsubscribe);

  window.dispatchEvent(
    new CustomEvent("buddychaty:room-changed", {
      detail: normalizedRoomId
    })
  );

  return normalizedRoomId;
}

export async function leaveRoom() {
  if (presenceHeartbeat) {
    window.clearInterval(presenceHeartbeat);
    presenceHeartbeat = null;
  }

  if (activeRoomId && auth.currentUser && activePresenceRef) {
    await deleteDoc(activePresenceRef).catch(() => {});
  }

  firestoreListeners.forEach((unsubscribe) => unsubscribe());
  firestoreListeners.clear();

  activePresenceRef = null;
  activeRoomId = null;

  window.dispatchEvent(
    new CustomEvent("buddychaty:room-changed", {
      detail: null
    })
  );
}