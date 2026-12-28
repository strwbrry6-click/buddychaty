import {
  getRedirectResult,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  updateProfile
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { getDownloadURL, ref, uploadBytes } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-storage.js";
import { doc, getDoc, setDoc } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import {
  auth,
  authPersistenceReady,
  db,
  googleProvider,
  profilePhotoUploadsEnabled,
  storage
} from "./firebase-config.js";

const authListeners = new Set();
let signInInProgress = false;
let hasPublishedInitialState = false;
let latestAuthUser = null;
let resolveAuthReady;
let persistenceReady = false;
let persistenceError = null;

export const authReady = new Promise((resolve) => {
  resolveAuthReady = resolve;
});

const authorizedHosts = new Set([
  "buddychaty.vercel.app",
  "buddychaty.firebaseapp.com",
  "buddychaty.web.app",
  "localhost",
  "127.0.0.1"
]);

export function getAuthHostWarning() {
  const hostname = window.location.hostname.toLowerCase();
  return authorizedHosts.has(hostname)
    ? ""
    : `This preview host (${hostname}) is not an authorized Firebase Auth domain. Open https://buddychaty.vercel.app or add the hostname in Firebase Authentication > Settings > Authorized domains.`;
}

function getErrorDetails(error) {
  const messages = {
    "auth/unauthorized-domain": "Add this site to Firebase Authentication > Settings > Authorized domains.",
    "auth/web-storage-unsupported": "Enable browser storage and cookies, then retry in a top-level browser tab.",
    "auth/cookies-blocked": "Allow cookies and site storage for Google sign-in.",
    "auth/network-request-failed": "Check the network connection and retry sign-in.",
    "auth/popup-blocked": "The browser blocked the sign-in popup. Allow popups for this site and try again.",
    "auth/cancelled-popup-request": "A sign-in popup was cancelled. Retry once from this tab.",
    "auth/account-exists-with-different-credential": "This email already uses another sign-in method. Sign in with the existing method."
  };
  return {
    code: error?.code || "auth/unknown",
    message: error?.message || String(error || "Unknown authentication error"),
    customData: error?.customData || null,
    guidance: messages[error?.code] || "Check the Firebase Auth configuration and try again."
  };
}

function reportAuthError(error, operation) {
  const detail = { ...getErrorDetails(error), operation };
  console.error(`[BuddyChaty Auth] ${detail.code}: ${detail.message}`, {
    customData: detail.customData,
    operation
  });
  if (document.body.classList.contains("auth-loading")) {
    const startupNotice = document.getElementById("authStartupNotice");
    if (startupNotice) {
      startupNotice.textContent = `${detail.code}: ${detail.message}`;
      startupNotice.hidden = false;
    }
  }
  window.dispatchEvent(new CustomEvent("buddychaty:auth-error", { detail }));
}

function setSignInBusy(busy) {
  const button = document.querySelector("[data-auth='sign-in']");
  if (button) {
    button.disabled = busy;
    button.setAttribute("aria-busy", String(busy));
  }
}

setSignInBusy(true);
const persistenceInitialization = authPersistenceReady.then(
  () => {
    persistenceReady = true;
    setSignInBusy(false);
  },
  (error) => {
    persistenceError = error;
    reportAuthError(error, "auth-persistence");
    setSignInBusy(false);
  }
);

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

function publishAuthState(user) {
  const isInitialState = !hasPublishedInitialState;
  latestAuthUser = user;
  hasPublishedInitialState = true;

  if (user) {
    renderAuthenticatedUser(user);
  } else {
    renderSignedOutUser();
  }

  document.getElementById("authLoadingScreen")?.setAttribute("hidden", "");
  document.body.classList.remove("auth-loading");
  authListeners.forEach((callback) => {
    try {
      callback(user);
    } catch (error) {
      console.error("[BuddyChaty Auth] Auth-state listener failed", error);
    }
  });
  window.dispatchEvent(
    new CustomEvent("buddychaty:auth-state", {
      detail: user
    })
  );
  if (isInitialState) resolveAuthReady(user);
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
  if (hasPublishedInitialState) {
    try {
      callback(latestAuthUser);
    } catch (error) {
      console.error("[BuddyChaty Auth] Auth-state listener failed", error);
    }
  }
  return () => authListeners.delete(callback);
}

function startPopupSignIn() {
  if (signInInProgress) return Promise.resolve(null);
  const hostWarning = getAuthHostWarning();
  if (hostWarning) {
    const error = Object.assign(new Error(hostWarning), { code: "auth/unauthorized-domain" });
    reportAuthError(error, "sign-in");
    return Promise.reject(error);
  }

  if (!persistenceReady) {
    const error = persistenceError
      || Object.assign(new Error("Firebase sign-in persistence is still initializing. Try again shortly."), {
        code: "auth/persistence-not-ready"
      });
    if (!persistenceError) reportAuthError(error, "popup-sign-in");
    return Promise.reject(error);
  }

  signInInProgress = true;
  setSignInBusy(true);
  try {
    googleProvider.setCustomParameters({ prompt: "select_account" });
    return signInWithPopup(auth, googleProvider)
      .then((result) => result.user)
      .catch((error) => {
        reportAuthError(error, "popup-sign-in");
        throw error;
      })
      .finally(() => {
        signInInProgress = false;
        setSignInBusy(false);
      });
  } catch (error) {
    signInInProgress = false;
    setSignInBusy(false);
    reportAuthError(error, "popup-sign-in");
    return Promise.reject(error);
  }
}

export async function signOutUser() {
  try {
    await signOut(auth);
  } catch (error) {
    reportAuthError(error, "sign-out");
    throw error;
  }
}

export async function updateCurrentUserProfile({ displayName, username, theme = "light", photoFile }) {
  const user = auth.currentUser;
  if (!user) {
    throw new Error("Sign in before editing your profile.");
  }

  let photoURL = user.photoURL;
  let photoUploadWarning = "";
  if (photoFile) {
    if (!profilePhotoUploadsEnabled) {
      photoUploadWarning = "Profile details saved. Custom photo upload is not enabled; your Google photo remains in use.";
    } else {
      try {
        const photoRef = ref(storage, `users/${user.uid}/profile-photo`);
        await uploadBytes(photoRef, photoFile, { contentType: photoFile.type });
        photoURL = await getDownloadURL(photoRef);
      } catch (error) {
        photoUploadWarning =
          error?.code === "storage/unknown"
            ? "Profile details saved, but custom photo upload is unavailable."
            : `Profile details saved, but photo upload failed (${error?.code || "storage/unknown"}).`;
      }
    }
  }

  const writes = await Promise.allSettled([
    updateProfile(user, {
      displayName: displayName.trim(),
      ...(photoURL ? { photoURL } : {})
    }),
    setDoc(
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
    )
  ]);
  const failures = writes
    .filter((result) => result.status === "rejected")
    .map((result) => result.reason);
  const syncWarning = failures
    .map((error) => `${error?.code || "sync/error"}: ${error?.message || String(error)}`)
    .join("; ");
  failures.forEach((error) => {
    console.error("[BuddyChaty Auth] Profile cloud write failed", error);
  });

  renderAuthenticatedUser(user);

  window.dispatchEvent(
    new CustomEvent("buddychaty:auth-profile-updated", {
      detail: user
    })
  );
  return { user, photoUploadWarning, syncWarning };
}

onAuthStateChanged(auth, (user) => {
  latestAuthUser = user;
  publishAuthState(user);
}, (error) => {
  reportAuthError(error, "auth-state-observer");
});

const redirectResultPromise = (async () => {
  await persistenceInitialization;
  try {
    await getRedirectResult(auth);
  } catch (error) {
    reportAuthError(error, "redirect-result");
  }
})();

const targets = getAuthTargets();
targets.signInButton?.addEventListener("click", () => {
  startPopupSignIn().catch((error) => {
    console.error("[BuddyChaty Auth] Sign-in action failed", error);
  });
});

export { redirectResultPromise };