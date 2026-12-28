# App release: how a new version of the phone app goes out

Two ways out. Most changes go over the air. A new build is only for native changes.

| What changed | What to do |
|---|---|
| Screens, wording, logic in `mobile/app`, `mobile/components`, `mobile/lib` | Update over the air (steps 1 to 4) |
| A native package, a permission, `mobile/app.json`, `mobile/plugins`, `mobile/modules` | New iPhone build and new Android build, then updates again |

## Inputs

- Reference: `mobile/app.json`, `mobile/eas.json`, `mobile/.fingerprintignore`
- Working: the merged commit on `master`

## Process

1. Deploy the server first when the app calls a new address. The app must never ask an old server for something it does not have.
2. Release from a fresh clone of `master` with `git clone -c core.autocrlf=false`, then `npm ci` in `mobile/`. Never from a working folder: on Windows the build tool uploads ignored files too, such as `google-services.json` and old build output.
3. Set `EXPO_PUBLIC_API_URL` to the live address and run `npx expo export --clear`. The built files must hold the live address and no test address.
4. Publish with `eas update --channel production --skip-bundler`. The runtime version it prints must be the one inside the installed apps. If it is not, the update reaches nobody.
5. iPhone build. First push the commit to a branch named `ios-rehearsal/<name>`. `.github/workflows/ios-rehearsal.yml` then compiles it on a free Mac with the same npm and Xcode. Only when that passes, and the owner has agreed to spend a build: `eas build --platform ios --profile ios-testflight --non-interactive`.
6. Android build: made on your own computer with `expo prebuild` and Gradle, signed with the app's own key. Delete the old generated bundle first, because Gradle keeps it even when the address changed.

## Rules

1. An app only takes updates with its own runtime version. That version is a fingerprint of everything native.
2. `mobile/.fingerprintignore` leaves out three files that differ between computers and never change what the app can run. Changing that list changes the fingerprint, so both apps need a new build.
3. Signing keys and `google-services.json` never enter git.

## Check

- Install the released app, open it twice, and read its log: the first start loads the update, the second finds nothing newer.
- The fingerprint from the fresh clone matches the one in the installed app (`npx expo-updates fingerprint:generate`).
