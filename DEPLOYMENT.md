# Deployment Checklist

## Web — Vercel

### 1. Connect repo
Import `perfect-cleaners` in Vercel. Set:
- **Framework preset**: Next.js
- **Root directory**: `apps/web`
- **Build command**: `npm run build` (default)
- **Output**: `.next` (default)

### 2. Environment variables
Set all of these in **Project Settings → Environment Variables**.
Mark each as **Production** + **Preview** as appropriate.

| Variable | Where to get it | Env |
|---|---|---|
| `NEXT_PUBLIC_FIREBASE_API_KEY` | Firebase console → Project settings → Web app | All |
| `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN` | same | All |
| `NEXT_PUBLIC_FIREBASE_PROJECT_ID` | same | All |
| `NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET` | same | All |
| `NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID` | same | All |
| `NEXT_PUBLIC_FIREBASE_APP_ID` | same | All |
| `NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID` | same (optional — GA4) | All |
| `FIREBASE_ADMIN_PROJECT_ID` | Firebase console → Service accounts | All |
| `FIREBASE_ADMIN_CLIENT_EMAIL` | Firebase console → Service accounts | All |
| `FIREBASE_ADMIN_PRIVATE_KEY` | Firebase console → Service accounts → Generate new key | All |
| `MSG91_AUTH_KEY` | msg91.com → API → Auth Key | All |
| `CRON_SECRET` | Generate one (see `CRON_SETUP.md`) | Production |
| `RAZORPAY_KEY_ID` | dashboard.razorpay.com → API Keys | Production = live key; Preview = test key |
| `RAZORPAY_KEY_SECRET` | same | Production = live key; Preview = test key |
| `NEXT_PUBLIC_BASE_URL` | Your domain | `https://perfectcleaners.co.in` for Prod |

> **`FIREBASE_ADMIN_PRIVATE_KEY`**: paste the raw value from the JSON file as-is.
> Vercel stores it correctly. Do **not** escape the newlines manually.

### 3. Custom domain
Add `perfectcleaners.co.in` and `www.perfectcleaners.co.in` in Vercel → Domains.
Update DNS at your registrar to point to Vercel's nameservers or A record.

### 4. Firebase Auth authorised domains
Firebase console → Authentication → Settings → Authorised domains →
add `perfectcleaners.co.in` and your Vercel preview domain (`*.vercel.app`).

---

## Mobile — EAS Build & Submit

### Prerequisites
```bash
npm install -g eas-cli
eas login
```

### Native config files (not in git — add manually)
| File | Where to get it |
|---|---|
| `apps/mobile/google-services.json` | Firebase console → Android app → Download |
| `apps/mobile/GoogleService-Info.plist` | Firebase console → iOS app → Download |

### App environment
| Variable | Purpose |
|---|---|
| `EXPO_PUBLIC_WEB_API_URL` | Website the app calls (default `https://perfectcleaners.co.in`) |
| `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` | Google sign-in |

### Signing key
Every release must be signed with the same key: Android refuses to update an installed app
signed with a different one. Create it once, keep a backup outside this repo, never commit it.

### EAS secrets (alternative to .env for CI builds)
```bash
cd apps/mobile
eas secret:create --scope project --name EXPO_PUBLIC_RAZORPAY_KEY_ID --value rzp_live_…
```

### Build commands
```bash
cd apps/mobile

# Development build (dev client, internal distribution)
eas build --profile development --platform android

# Preview APK for internal testing
eas build --profile preview --platform android

# Production AAB for Play Store
eas build --profile production --platform android

# Production IPA for App Store
eas build --profile production --platform ios
```

### Submit to stores
```bash
# After a successful production build:
eas submit --platform android   # uploads AAB to Play Store (internal track)
eas submit --platform ios       # uploads IPA to App Store Connect

# Fill in before first iOS submit (eas.json → submit.production.ios):
# - ascAppId: App Store Connect → App → General → Apple ID
# - appleTeamId: developer.apple.com → Membership → Team ID
```

### OTA updates (after production is live)
```bash
# Push a JS-only update without a new store release:
eas update --channel production --message "Fix booking detail crash"
```

---

## Firebase — database rules and indexes

There are no Cloud Functions; server code runs on Vercel.

```bash
npx firebase-tools deploy --only firestore:rules,firestore:indexes --project perfect-cleaners
```

A new index takes a few minutes to build. Until then, queries that need it fail.

## Scheduled jobs and SMS

- Eight jobs and a watchdog run from cron-jobs.org: see `CRON_SETUP.md`. Without them no sessions
  are created and nobody is billed.
- SMS (MSG91) and the operator registration it needs: see `91MSG_SETUP.md`.

## Order for a release

1. Push to `main`: Vercel deploys the website.
2. Deploy rules and indexes if they changed.
3. Build the app last, since it calls the website's API.
