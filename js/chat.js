import {
  addDoc,
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { auth, db } from "./firebase-config.js";

let unsubscribeMessages = null;
let activeRoomId = null;

export function unsubscribeChat() {
  if (typeof unsubscribeMessages === "function") {
    unsubscribeMessages();
  }
  unsubscribeMessages = null;
  activeRoomId = null;
}

export function subscribeToMessages(roomId, callback) {
  if (typeof callback !== "function") {
    throw new TypeError("Message callback must be a function");
  }
  unsubscribeChat();
  activeRoomId = roomId;

  const messagesQuery = query(
    collection(db, "rooms", roomId, "messages"),
    orderBy("createdAt", "asc"),
    limit(200)
  );

  unsubscribeMessages = onSnapshot(
    messagesQuery,
    (snapshot) => {
      const messages = snapshot.docs.map((messageDoc) => ({
        id: messageDoc.id,
        ...messageDoc.data()
      }));
      callback(messages);
    },
    (error) => {
      window.dispatchEvent(
        new CustomEvent("buddychaty:chat-error", {
          detail: error
        })
      );
    }
  );
}

export async function sendMessage(roomId, text, fileShare = null) {
  const user = auth.currentUser;
  if (!user) {
    throw new Error("Sign in before sending messages.");
  }

  const content = String(text || "").trim();
  if (!content && !fileShare) {
    throw new Error("Enter a message or attach a file.");
  }

  let senderName = user.displayName || user.email || "User";
  let senderPhotoURL = user.photoURL || null;
  try {
    const profileSnapshot = await getDoc(doc(db, "users", user.uid));
    if (profileSnapshot.exists()) {
      const profile = profileSnapshot.data();
      senderName = profile.displayName || senderName;
      senderPhotoURL = profile.photoURL || senderPhotoURL;
    }
  } catch {
    // Keep Firebase Auth profile values if the optional user profile is unavailable.
  }

  const message = {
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
    createdAt: serverTimestamp()
  };

  await addDoc(collection(db, "rooms", roomId || activeRoomId, "messages"), message);
}