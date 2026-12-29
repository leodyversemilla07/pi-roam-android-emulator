# Pi Roam Android Emulator

Open an Android screen beside Chat in Pi Roam. Tap and swipe in the pane as you would on a phone. The emulator runs in the background on Windows; you don't need Android Studio or a separate emulator window.

## Install

Needs Pi Roam 1.12 on Windows, the Android SDK on the same machine, and an Android virtual device named `pixel36`. If you don't have one, [set up the Android SDK and virtual device](docs/android-sdk.md).

On the **Plugins** page, choose **Add plugin** and paste:

```text
git:github.com/leodyversemilla07/pi-roam-android-emulator
```

Or install from a terminal on the machine running Pi Roam:

```sh
pi-roam plugin install git:github.com/leodyversemilla07/pi-roam-android-emulator
```

Then sign in as the Pi owner, open a **Coding** session, and choose **+ → Android Emulator**. Select **Start** if Android isn't already running. If Windows refuses the install with a symlink permission error, see [local installation](docs/android-sdk.md#install-locally-on-windows).

## Use it

- **Tap or swipe.** Click the Android screen to tap, or drag across it to swipe. The pane has **Back**, **Home**, and **Recents** buttons.
- **Watch what's running.** **Live video** means your browser is decoding the H.264 stream. **Ready · Screenshots** means it's showing still frames instead. Touch and keys work in either mode.
- **Try your own app.** [Install an APK with ADB](docs/android-sdk.md#install-an-apk) while the emulator is running. Open it from the Android launcher in the pane.
- **Leave Android running.** Closing the pane stops mirroring, not the emulator. Use **Stop** to shut Android down.

## How it works

The plugin checks that the local emulator on ports 5580 and 5581 is `pixel36` before it sends any device commands. A bundled scrcpy server encodes the screen, and the pane decodes it with WebCodecs. There's no first-run scrcpy download. See [third-party notices](THIRD-PARTY-NOTICES.md) for the server's source and license.

Only the signed-in Pi owner can see or control the emulator through the pane. Video and input go over Pi Roam's connection; scrcpy uses a temporary loopback ADB tunnel, not a separate public web port. Sharing the session doesn't give other readers access to the emulator.

## Limits

- One Windows host and one AVD. The plugin doesn't control physical phones or emulators on another machine.
- One live pane at a time. Another pane can still use screenshots, as can browsers without H.264 WebCodecs support.
- No audio, and no AVD creation or APK installation from the pane.

## Develop

Use Node.js 26.15.1 or newer. From a checkout:

```sh
npm ci --ignore-scripts
npm run check
npm test
```

The plugin facets and runtime are at the repository root. Tests are in `test/`, and the bundled Android server is in `scrcpy/`.
