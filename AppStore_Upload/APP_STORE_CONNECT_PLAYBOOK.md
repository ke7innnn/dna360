# DNA 360 — Apple App Store Production Playbook

**App Bundle ID:** `in.dna360.app`  
**Version:** `1.0.3` · **Build Number:** `4`  
**Platform:** iOS (iPhone Only, iOS 14.0+)  
**Legal Entity:** Base Fitness Private Limited (DNA 360 Fitness, Powai)

---

## 1. Included Production Assets (Ready to Drag & Drop)
All assets have been generated as 24-bit RGB PNGs (`hasAlpha: no`) matching Apple specifications:
- **App Icon (embedded in `Assets.xcassets` + standalone):** `AppStore_Upload/AppStore_Icon_1024x1024.png` (`1024×1024`)
- **iPhone 6.7" / 6.9" Screenshots (`1290×2796`):**
  1. `AppStore_Upload/Screenshots_iPhone_6.7_1290x2796/01_CheckIn_QR_Pass.png`
  2. `AppStore_Upload/Screenshots_iPhone_6.7_1290x2796/02_Book_Classes_Pilates.png`
  3. `AppStore_Upload/Screenshots_iPhone_6.7_1290x2796/03_Workout_Programs.png`
  4. `AppStore_Upload/Screenshots_iPhone_6.7_1290x2796/04_Strength_Progress.png`
- **Privacy Manifest (`ITMS-91053`):** `ios/App/App/PrivacyInfo.xcprivacy` (registered in `project.pbxproj`)
- **Offline Fallback Page:** `public/offline.html` wired into `capacitor.config.ts` (`server.errorPath`)

---

## 2. How to Build & Upload the iOS Build to App Store Connect

### Option A — Apple Xcode Cloud (Recommended if Xcode is not installed locally)
The repository already includes `ios/App/ci_scripts/ci_post_clone.sh`, which installs Node, runs `npx cap copy ios`, and runs `pod install` automatically on Apple's cloud Mac runners:
1. Open [App Store Connect](https://appstoreconnect.apple.com) → **Apps → + New App**.
2. Choose **iOS**, Name: **`DNA 360`**, Primary Language: **English (U.S.)** or **English (U.K.)**, Bundle ID: **`in.dna360.app`**, SKU: **`dna360-powai-ios`**.
3. Open **Xcode Cloud** tab in App Store Connect → connect GitHub repo `ke7innnn/dna360` → select `ios/App/App.xcworkspace` → scheme **`App`**.
4. Set archive action to **App Store Connect (Distribution)** and trigger **Start Build** on `main`.

### Option B — Local Mac with Xcode Installed
1. Ensure Xcode (from Mac App Store) + CocoaPods (`brew install cocoapods`) are installed.
2. Run:
   ```bash
   sudo xcode-select -s /Applications/Xcode.app/Contents/Developer
   npm run cap:sync
   open ios/App/App.xcworkspace
   ```
3. In Xcode: select the **App** target → **Signing & Capabilities** → select your Apple Developer Team → ensure **Automatically manage signing** is checked and Bundle Identifier is `in.dna360.app`.
4. Select **Any iOS Device (arm64)** → **Product → Archive** → **Distribute App → App Store Connect → Upload**.

---

## 3. App Store Connect Listing Metadata (Copy-Paste Ready)

- **Name:** `DNA 360`
- **Subtitle:** `Powai Fitness & Pilates Studio`
- **Primary Category:** `Health & Fitness`
- **Age Rating:** `17+` (or complete questionnaire matching 18+ studio membership)
- **Copyright:** `© 2026 Base Fitness Private Limited`
- **Privacy Policy URL:** `https://dna360.in/privacy-policy`
- **Support URL:** `https://dna360.in/contact`
- **Marketing URL:** `https://dna360.in`

### Promotional Text (170 chars max)
> Official DNA 360 Powai member companion — live QR gate pass, Reformer Pilates & group studio bookings, trainer workout splits, and strength progress tracking.

### Keywords (100 chars max)
> dna360,gym,fitness,pilates,reformer,powai,workout,personal training,membership,checkin

### Description
> DNA 360 is the official companion app for members of DNA 360 Fitness in Hiranandani Gardens, Powai, Mumbai.
>
> Key Member Features:
> • Dynamic QR Turnstile Pass: Instant, auto-refreshing 30-second QR pass for contactless studio entry.
> • Reformer Pilates & Group Classes: Browse live studio batches (MWF & TThSat), check real-time bed/spot availability, book or cancel sessions, and use adjustment credits.
> • Trainer & Self-Coached Workout Programs: Follow your assigned coach's progressive split or studio templates, log sets, reps, and weights in real time with a built-in rest timer.
> • Strength, PRs & InBody Progress: Track personal records, workout volume, attendance streaks, and body composition metrics.
> • Membership & PT Ledger: View active plans, expiry dates, personal training session balances, GST tax invoices, and self-service profile/account controls.

---

## 4. App Privacy (App Store Connect Privacy Nutrition Labels)
Match `PrivacyInfo.xcprivacy`:
- **Does this app use tracking?** **No**
- **Data Linked to User (Used for App Functionality only):**
  - Contact Info: **Name**, **Email Address**, **Phone Number**
  - Identifiers: **User ID** (member code / account ID)
  - Health & Fitness: **Fitness** (workout logs, sets/reps, InBody composition scans)

---

## 5. App Review Information (CRITICAL — Copy-Paste Verbatim)
- **Sign-in required:** **Yes**
  - **Username / Email:** `member@dna360.in`
  - **Password:** `Aarav@123`
- **Notes for App Review (Explains Razorpay Exemption under Guideline 3.1.3(e)):**
  > DNA 360 is the official companion app for existing and enrolling physical members of DNA 360 Fitness & Reformer Pilates Studio in Powai, Mumbai, India.
  >
  > Sign-In Demo Account: `member@dna360.in` / `Aarav@123` (pre-configured active membership with QR turnstile pass, class booking, and workout tracking).
  >
  > Payments Compliance (Guideline 3.1.3(e) — Physical Services): All payments and upgrades processed via Razorpay inside the app are exclusively for physical, in-person gym facility access, physical Reformer Pilates studio classes, and 1-on-1 in-person personal training sessions delivered at our physical Powai studio. No digital-only goods, digital content, or virtual subscriptions are sold.
  >
  > Account Deletion (Guideline 5.1.1(v)): Members can delete their account directly inside the app via the Top Bar Profile icon → "Delete Account & Data", or via web at https://dna360.in/delete-account.
