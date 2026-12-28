// Firebase configuration placeholder.
// Replace these values with the web app configuration from Firebase Console.
// For Firebase JS SDK v7.20.0 and later, measurementId is optional
const firebaseConfig = {
  apiKey: "AIzaSyD-JNNSC2DIF1a-_bRub0t0evXgOBZKtqA",
  authDomain: "buddychaty.firebaseapp.com",
  projectId: "buddychaty",
  storageBucket: "buddychaty.firebasestorage.app",
  messagingSenderId: "828739636150",
  appId: "1:828739636150:web:edb19fc96c2f2654b00f17",
  measurementId: "G-YK6902J5EM"
};

import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  browserLocalPersistence,
  getAuth,
  GoogleAuthProvider,
  setPersistence
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { getStorage } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-storage.js";

const app = getApps().length ? getApps()[0] : initializeApp(firebaseConfig);

export const auth = getAuth(app);
export const authPersistenceReady = setPersistence(auth, browserLocalPersistence);
export const db = getFirestore(app);
export const storage = getStorage(app);
export const googleProvider = new GoogleAuthProvider();
export const profilePhotoUploadsEnabled = false;