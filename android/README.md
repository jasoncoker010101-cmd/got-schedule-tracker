# G.O.T. Games — Android Play Store project

Android Trusted Web Activity shell for the G.O.T. Games service.

- Application ID: `com.gotgames.mobile`
- Display name: `G.O.T. Games`
- Website: `https://got-games-schedule.aclclouds.online`

## Before Google Play release

1. Create or select your Google Play Console developer account.
2. Create the app using package name `com.gotgames.mobile` (package IDs cannot be renamed after publishing).
3. Generate a release upload keystore and store it as GitHub Actions secrets; never commit it.
4. Build and upload the signed Android App Bundle (.aab) to Play Console.
5. Enable Play App Signing and copy the **App signing certificate SHA-256** fingerprint from Play Console.
6. Publish `/.well-known/assetlinks.json` with package name `com.gotgames.mobile` and the Play App Signing SHA-256 fingerprint. Until verification is in place, Android may open a browser Custom Tab instead of a full-screen trusted activity.
7. Complete Play Console app content, privacy policy, data safety, age rating, screenshots, and testing requirements.

Accounts, anime links, schedule data, watch progress, and profile data continue using the existing website services. The Android shell does not bypass Patreon access controls.

## Build

The Android project is prepared for an Android App Bundle build. A Play Store upload must be signed with the app's release upload key; do not upload an unsigned bundle.
