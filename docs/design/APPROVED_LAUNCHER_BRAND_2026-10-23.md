# PersAI launcher / splash — approved asset contract (23.10.2026)

All exported mobile icon artwork is based exclusively on \`REF-ICON-A.png\` within the immutable, SHA-256-verified \`docs/design/references/PersAI_Nebula_Approved_References.zip\`. This is NOT the smaller in-app animated \`REF-ORB-B\` and not the retired light mark \`brand/persai-approved-light.png\`.

The owner selected **variant Б**. Zoom REF-ICON-A to 124% around (50%, 49.5%) and crop away the white surround. Keep the original ZIP unchanged. No background fill is needed.

`mobile/scripts/generate-brand.cjs` runs automatically when Expo loads `mobile/app.config.js` and can be run manually after `npm ci`. It regenerates four 1024×1024 PNGs from this crop.

- `assets/icon.png` — opaque full-colour square for Android legacy, iOS and the lock screen. `FloatingBrand` rounds the corners at display time.
- `assets/adaptive-icon.png` — the crop covers the central 72 dp of Android’s 108 dp foreground. The outer padding is transparent and the orb fits inside the 66 dp safe zone.
- `assets/monochrome-icon.png` — the same framing with luma mapped to alpha for themed icons on Android 13+.
- `assets/splash.png` — the same colours as `icon.png` with transparent corners matching the lock screen’s 20% radius.

The existing tracked PNGs are fallbacks for direct source/test browsing; **they are overwritten from the approved original during every native and Expo build**. Never hand-edit them, and do not revert to the retired light icon generator. GitHub PR CI must execute \`node --test scripts/approved-brand.test.cjs\` and native prebuild. For the release APK, inspect app drawer, legacy launcher, circle/squircle masks, light/dark and themed Android launcher, and splash screen. CI proof of source hashes and PNG geometry does not replace a physical launcher check.

Do not change Android package ID, signing key, storage, in-app Skia orb or generated icons in unrelated UI PRs.
