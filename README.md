# BuddyChaty

BuddyChaty is a static, real-time shared chat and folder workspace built with HTML, Tailwind CSS CDN, Vanilla JavaScript ES modules, Firebase Authentication, Firestore, and Firebase Storage.

## Firebase setup

1. Create a Firebase project.
2. Enable **Authentication > Sign-in method > Google**.
3. Add your Vercel and local development domains under **Authentication > Settings > Authorized domains**.
4. Create a Firestore database and deploy `firestore.rules`.
5. Enable Firebase Storage and deploy `storage.rules`.
6. Open Firebase Project Settings and copy the Web App configuration.
7. Replace the placeholders in `js/firebase-config.js`.

## Deploy Firestore and Storage rules

Install the Firebase CLI only outside this repository if needed:

```bash
npm install -g firebase-tools
firebase login
firebase init
firebase deploy --only firestore:rules,storage
```

The rules allow authenticated users to join room member, presence, message, and file collections only when they belong to that room.

## Local development

Serve the repository with a static server because ES modules require HTTP:

```bash
python -m http.server 4173
```

Open `http://localhost:4173`. Add `localhost` to Firebase Authorized domains.

## Vercel deployment

1. Import the repository in Vercel.
2. Keep the framework preset as **Other**.
3. Use the repository root as the output directory.
4. Deploy.

`vercel.json` supplies static routing and security headers.

## Storage and video quota

Firebase Spark/Blaze limits, Storage egress, bandwidth, and quota vary by project billing status and region. Large videos can consume Storage and egress quickly.

- Keep a 5 GB per-file application guard.
- Monitor Firebase Storage usage and billing alerts.
- Prefer Blaze only after budget alerts and usage monitoring are configured.
- Firebase Storage is a convenient free-tier starting point, but sustained video delivery can become expensive.

For lower video egress cost or custom object-storage behavior, use Cloudflare R2 as an optional future backend. The current app is not connected to R2.