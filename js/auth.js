import {
  getRedirectResult,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  updateProfile
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { getDownloadURL, ref, uploadBytes } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-storage.js";
import { doc, getDoc, setDoc } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { auth, db, googleProvider, storage } from "./firebase-config.js";

const authListeners = new Set();
let redirectHandled = false;

function isMobileDevice() {
  return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(
    navigator.userAgent
  );
}

function getAuthTargets() {
  return {
    signInButton:
      document.querySelector("[data-auth='sign-in']")
      || document.getElementById("googleSignIn"),
    signOutButton:
      document.querySelector("[data-auth='sign-out']")
      || document.getElementById("signOut"),
    badge:
      document.querySelector("[data-auth='badge']")
      || document.getElementById("userBadge"),
    avatar:
      document.querySelector("[data-auth='avatar']")
      || document.getElementById("userAvatar"),
    menuAvatar: document.getElementById("menuAvatar"),
    profileInitials: document.getElementById("profileInitials"),
    menuInitials: document.getElementById("menuInitials"),
    profileName: document.getElementById("profileName"),
    profileEmail: document.getElementById("profileEmail"),
    name:
      document.querySelector("[data-auth='name']")
      || document.getElementById("userName")
  };
}

function getInitials(user) {
  const source =
    user?.displayName
    || user?.email
    || "User";
  const parts = source.trim().split(/\s+/).filter(Boolean);
  if (parts.length > 1) {
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

function setAvatarFallback(targets, user) {
  const initials = getInitials(user);
  if (targets.profileInitials) targets.profileInitials.textContent = initials;
  if (targets.menuInitials) targets.menuInitials.textContent = initials;
}

function bindAvatarImage(image, fallback, user) {
  if (!image) return;
  const showFallback = () => {
    image.hidden = true;
    if (fallback) fallback.hidden = false;
  };
  image.onerror = showFallback;
  if (user?.photoURL) {
    image.src = user.photoURL;
    image.hidden = false;
    if (fallback) fallback.hidden = true;
  } else {
    showFallback();
  }
}

function renderAuthenticatedUser(user) {
  const targets = getAuthTargets();

  if (targets.badge) {
    targets.badge.hidden = false;
  }
  if (targets.signInButton) {
    targets.signInButton.hidden = true;
  }
  if (targets.signOutButton) {
    targets.signOutButton.hidden = false;
  }
  setAvatarFallback(targets, user);
  if (targets.avatar) {
    bindAvatarImage(targets.avatar, targets.profileInitials, user);
  }
  if (targets.menuAvatar) {
    bindAvatarImage(targets.menuAvatar, targets.menuInitials, user);
  }
  if (targets.name) {
    targets.name.textContent = user?.displayName || user?.email || "User";
  }
  if (targets.profileName) {
    targets.profileName.textContent = user?.displayName || user?.email || "User";
  }
  if (targets.profileEmail) {
    targets.profileEmail.textContent = user?.email || "Signed in";
  }
}

function renderSignedOutUser() {
  const targets = getAuthTargets();

  if (targets.badge) {
    targets.badge.hidden = true;
  }
  if (targets.signInButton) {
    targets.signInButton.hidden = false;
  }
  if (targets.signOutButton) {
    targets.signOutButton.hidden = true;
  }
  if (targets.avatar) {
    targets.avatar.removeAttribute("src");
    targets.avatar.hidden = true;
  }
  if (targets.menuAvatar) {
    targets.menuAvatar.removeAttribute("src");
    targets.menuAvatar.hidden = true;
  }
  if (targets.profileInitials) {
    targets.profileInitials.textContent = "U";
    targets.profileInitials.hidden = false;
  }
  if (targets.menuInitials) {
    targets.menuInitials.textContent = "U";
    targets.menuInitials.hidden = false;
  }
  if (targets.name) {
    targets.name.textContent = "";
  }
}

export async function getCurrentUserProfile() {
  const user = auth.currentUser;
  if (!user) return null;
  const snapshot = await getDoc(doc(db, "users", user.uid));
  return snapshot.exists()
    ? snapshot.data()
    : {
        displayName: user.displayName || user.email || "User",
        email: user.email || null,
        photoURL: user.photoURL || null,
        role: "Workspace Member"
      };
}

export function onAuthUserChanged(callback) {
  if (typeof callback !== "function") {
    throw new TypeError("Auth callback must be a function");
  }

  authListeners.add(callback);
  return () => authListeners.delete(callback);
}

export async function signInWithGoogle() {
  googleProvider.setCustomParameters({ prompt: "select_account" });

  if (isMobileDevice()) {
    await signInWithRedirect(auth, googleProvider);
    return null;
  }

  try {
    const result = await signInWithPopup(auth, googleProvider);
    return result.user;
  } catch (error) {
    const redirectErrors = new Set([
      "auth/popup-blocked",
      "auth/popup-closed-by-user",
      "auth/cancelled-popup-request",
      "auth/operation-not-supported-in-this-environment"
    ]);

    if (redirectErrors.has(error.code)) {
      await signInWithRedirect(auth, googleProvider);
      return null;
    }

    throw error;
  }
}

export async function signOutUser() {
  await signOut(auth);
}

export async function updateCurrentUserProfile({ displayName, username, theme = "light", photoFile }) {
  const user = auth.currentUser;
  if (!user) {
    throw new Error("Sign in before editing your profile.");
  }

  let photoURL = user.photoURL;
  let photoUploadWarning = "";
  if (photoFile) {
    try {
      const photoRef = ref(storage, `users/${user.uid}/profile-photo`);
      await uploadBytes(photoRef, photoFile, { contentType: photoFile.type });
      photoURL = await getDownloadURL(photoRef);
    } catch (error) {
      photoUploadWarning =
        error?.code === "storage/unknown"
          ? "Profile saved, but photo upload is unavailable."
          : "Profile saved, but photo upload could not be completed.";
    }
  }

  await updateProfile(user, {
    displayName: displayName.trim(),
    ...(photoURL ? { photoURL } : {})
  });

  await setDoc(
    doc(db, "users", user.uid),
    {
      displayName: displayName.trim(),
      username: username.trim(),
      email: user.email || null,
      role: "Workspace Member",
      theme,
      photoURL: photoURL || null
    },
    { merge: true }
  );

  renderAuthenticatedUser(user);

  window.dispatchEvent(
    new CustomEvent("buddychaty:auth-profile-updated", {
      detail: user
    })
  );
  return { user, photoUploadWarning };
}

async function handleRedirectResult() {
  if (redirectHandled) {
    return;
  }

  redirectHandled = true;
  try {
    await getRedirectResult(auth);
  } catch (error) {
    window.dispatchEvent(
      new CustomEvent("buddychaty:auth-error", {
        detail: error
      })
    );
  }
}

onAuthStateChanged(auth, (user) => {
  if (user) {
    renderAuthenticatedUser(user);
  } else {
    renderSignedOutUser();
  }

  authListeners.forEach((callback) => callback(user));
  window.dispatchEvent(
    new CustomEvent("buddychaty:auth-state", {
      detail: user
    })
  );
});

handleRedirectResult();

const targets = getAuthTargets();
targets.signInButton?.addEventListener("click", () => {
  signInWithGoogle().catch((error) => {
    window.dispatchEvent(
      new CustomEvent("buddychaty:auth-error", {
        detail: error
      })
    );
  });
});
targets.signOutButton?.addEventListener("click", () => {
  signOutUser().catch((error) => {
    window.dispatchEvent(
      new CustomEvent("buddychaty:auth-error", {
        detail: error
      })
    );
  });
});