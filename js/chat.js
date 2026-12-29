import {
  addDoc,
  arrayUnion,
  collection,
  doc,
  enableNetwork,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { auth, db } from "./firebase-config.js";

let unsubscribeMessages = null;
let unsubscribeDirectChatList = null;
let activeThreadKey = null;
let activeMessages = [];
let messageCallback = null;
const pendingMessages = [];

function emitChatError(error) {
  window.dispatchEvent(new CustomEvent("buddychaty:chat-error", { detail: error }));
}

function publishMessages() {
  if (typeof messageCallback !== "function") return;
  const pending = pendingMessages.filter((message) =>
    message.threadKey === activeThreadKey
    && !activeMessages.some((saved) => saved.clientMessageId === message.clientMessageId)
  );
  messageCallback([...activeMessages, ...pending]);
}

function subscribeThread(threadKey, messagesRef, callback) {
  if (typeof callback !== "function") {
    throw new TypeError("Message callback must be a function");
  }
  unsubscribeChat();
  activeThreadKey = threadKey;
  activeMessages = [];
  messageCallback = callback;
  publishMessages();

  unsubscribeMessages = onSnapshot(
    query(messagesRef, orderBy("createdAt", "asc")),
    (snapshot) => {
      activeMessages = snapshot.docs.map((messageDoc) => ({
        id: messageDoc.id,
        ...messageDoc.data()
      }));
      publishMessages();
    },
    emitChatError
  );
}

export function unsubscribeChat() {
  if (typeof unsubscribeMessages === "function") unsubscribeMessages();
  unsubscribeMessages = null;
  activeThreadKey = null;
  activeMessages = [];
  messageCallback = null;
}

export function unsubscribeDirectChats() {
  if (typeof unsubscribeDirectChatList === "function") unsubscribeDirectChatList();
  unsubscribeDirectChatList = null;
}

export function subscribeToMessages(roomId, callback) {
  subscribeThread(
    `room:${roomId}`,
    collection(db, "rooms", roomId, "messages"),
    callback
  );
}

export function subscribeToDirectMessages(chatId, callback) {
  subscribeThread(
    `direct:${chatId}`,
    collection(db, "directChats", chatId, "messages"),
    callback
  );
}

function getUserProfile() {
  const user = auth.currentUser;
  if (!user) throw new Error("Sign in before sending messages.");
  const profile = window.buddyChatyProfile || {};
  return {
    user,
    senderName: profile.displayName || user.displayName || user.email || "User",
    senderPhotoURL: profile.photoURL || user.photoURL || null
  };
}

function sendToThread(threadKey, messagesRef, text, fileShare = null, directChatId = null) {
  const { user, senderName, senderPhotoURL } = getUserProfile();
  const content = String(text || "").trim();
  if (!content && !fileShare) {
    return Promise.reject(new Error("Enter a message or attach a file."));
  }

  const clientMessageId = crypto.randomUUID();
  const optimisticMessage = {
    id: `pending-${clientMessageId}`,
    clientMessageId,
    senderUid: user.uid,
    senderName,
    senderPhotoURL,
    text: content,
    type: fileShare ? "file_share" : "text",
    fileShare: fileShare
      ? {
          fileId: fileShare.fileId,
          name: fileShare.name || "Shared item",
          folderPath: fileShare.folderPath || "",
          size: Number(fileShare.size || 0)
        }
      : null,
    createdAt: new Date(),
    deliveryStatus: "sending",
    threadKey
  };
  pendingMessages.push(optimisticMessage);
  publishMessages();

  const message = {
    clientMessageId,
    senderUid: user.uid,
    senderName,
    senderPhotoURL,
    text: content,
    type: fileShare ? "file_share" : "text",
    fileShare: optimisticMessage.fileShare,
    createdAt: serverTimestamp()
  };

  return addDoc(messagesRef, message)
    .then(async (messageRef) => {
      const index = pendingMessages.findIndex((item) => item.clientMessageId === clientMessageId);
      if (index !== -1) pendingMessages.splice(index, 1);
      if (directChatId) {
        await updateDoc(doc(db, "directChats", directChatId), {
          lastMessage: content || "Shared a file",
          updatedAt: serverTimestamp(),
          memberUids: arrayUnion(user.uid)
        }).catch(emitChatError);
      }
      publishMessages();
      return messageRef;
    })
    .catch((error) => {
      const pending = pendingMessages.find((item) => item.clientMessageId === clientMessageId);
      if (pending) pending.deliveryStatus = "failed";
      if (activeThreadKey === threadKey) publishMessages();
      emitChatError(error);
      throw error;
    });
}

export function sendMessage(roomId, text, fileShare = null) {
  return sendToThread(
    `room:${roomId}`,
    collection(db, "rooms", roomId, "messages"),
    text,
    fileShare
  );
}

export function sendDirectMessage(chatId, text, fileShare = null) {
  return sendToThread(
    `direct:${chatId}`,
    collection(db, "directChats", chatId, "messages"),
    text,
    fileShare,
    chatId
  );
}

function getDirectChatId(firstEmail, secondEmail) {
  const emails = [firstEmail.toLowerCase(), secondEmail.toLowerCase()].sort();
  return crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(emails.join("\n"))
  ).then((digest) =>
    Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")
  );
}

export async function createDirectChat(recipientEmail) {
  const { user } = getUserProfile();
  const email = String(recipientEmail || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("Enter a valid email address.");
  }
  const ownEmail = String(user.email || "").toLowerCase();
  if (!ownEmail) throw new Error("Your account needs an email address to start a direct chat.");
  if (email === ownEmail) throw new Error("Enter someone else's email address.");

  const chatId = await getDirectChatId(ownEmail, email);
  const memberEmails = [ownEmail, email].sort();
  const currentProfile = window.buddyChatyProfile || {};
  await setDoc(doc(db, "directChats", chatId), {
    memberEmails,
    memberUids: [user.uid],
    memberProfiles: arrayUnion({
      email: ownEmail,
      displayName: currentProfile.displayName || user.displayName || ownEmail,
      photoURL: currentProfile.photoURL || user.photoURL || null
    }),
    createdBy: user.uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  }, { merge: true });

  return {
    id: chatId,
    memberEmails,
    peerEmail: email,
    peerName: email,
    type: "direct"
  };
}

export function subscribeToDirectChats(callback) {
  unsubscribeDirectChats();
  const email = String(auth.currentUser?.email || "").toLowerCase();
  if (!email) {
    callback([]);
    return;
  }
  const chatsQuery = query(
    collection(db, "directChats"),
    // Firestore security rules restrict this query to the signed-in email member.
    where("memberEmails", "array-contains", email)
  );
  unsubscribeDirectChatList = onSnapshot(
    chatsQuery,
    (snapshot) => {
      callback(snapshot.docs.map((chatDoc) => ({
        id: chatDoc.id,
        ...chatDoc.data(),
        type: "direct"
      })));
    },
    emitChatError
  );
}

export function reconnectFirestore() {
  return enableNetwork(db);
}
