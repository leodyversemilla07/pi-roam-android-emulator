# Pi Roam Android Emulator

[![Pi Roam 1.12](https://img.shields.io/badge/Pi%20Roam-1.12-blue)](https://pi.dev) [![Platform: Windows](https://img.shields.io/badge/platform-Windows-0078D4)](#prerequisites) [![MIT License](https://img.shields.io/badge/license-MIT-green)](LICENSE)

Run and control an Android virtual device beside Chat in [Pi Roam](https://pi.dev). The emulator runs in the background on Windows, so you can test an Android app without opening Android Studio or a separate emulator window.

[Get started](#get-started) · [Use the emulator](#use-the-emulator) · [Troubleshooting](#troubleshooting) · [Develop the plugin](#develop-the-plugin)

## What you can do

- Start or stop the `pixel36` emulator from a Pi Roam Coding pane.
- Watch its screen over live H.264 video, tap or drag to swipe, and use the pane's Back, Home, and Recents buttons.
- Keep using the emulator with screenshot updates if the browser can't show live video.

## Get started

### Prerequisites

- **Pi Roam 1.12** running on Windows. Sign in as the Pi owner.
- **Android SDK Command-Line Tools**, [downloaded from Android Developers](https://developer.android.com/studio#command-tools), and Windows virtualization support for the Android Emulator. See [Android's hardware acceleration guide](https://developer.android.com/studio/run/emulator-acceleration) if the emulator can't start.
- Local ports **5580** (emulator console) and **5581** (ADB transport) available. A running `pixel36` already using these ports can be reused.

The plugin looks for the SDK at `ANDROID_HOME` or, if unset, `%LOCALAPPDATA%\Android\Sdk`.

### 1. Set up the virtual device

Skip this step if you already have an Android Virtual Device (AVD) named `pixel36`. Otherwise, with the Command-Line Tools in the SDK's `cmdline-tools\latest` folder, run in PowerShell:

```powershell
$sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { "$env:LOCALAPPDATA\Android\Sdk" }
$image = 'system-images;android-36;google_apis;x86_64'
& "$sdk\cmdline-tools\latest\bin\sdkmanager.bat" --licenses
& "$sdk\cmdline-tools\latest\bin\sdkmanager.bat" 'platform-tools' 'emulator' $image
& "$sdk\cmdline-tools\latest\bin\avdmanager.bat" create avd --name pixel36 --package $image --device pixel_7
```

### 2. Install the plugin

With Pi Roam running, install from GitHub:

```powershell
pi-roam plugin install git:github.com/leodyversemilla07/pi-roam-android-emulator
```

To update an installation made with that command:

```powershell
pi-roam plugin update git:github.com/leodyversemilla07/pi-roam-android-emulator
```

## Use the emulator

1. In a **Coding** session, open the **+** menu beside the pane tabs and select **Android Emulator**.
2. Select **Start** if the device is offline. Once Android boots, the pane shows **Live video** or **Ready · Screenshots**.
3. Click to tap or drag to swipe. If you close the pane, mirroring stops but Android keeps running. Select **Stop** to shut down Android.

To install your own APK, use ADB while the emulator is running:

```powershell
& "$sdk\platform-tools\adb.exe" -s emulator-5580 install -r .\your-app.apk
```

> [!NOTE]
> The plugin controls one local AVD. It doesn't create virtual devices, install APKs from the pane, or forward audio. Only one pane can use the live stream at a time; another pane can still use screenshots.

## Troubleshooting

| If you see… | Check… |
| --- | --- |
| **Android Emulator** is missing from the menu | Open a Coding session and check that **Pi Roam Android Emulator** is enabled and loaded in Pi Roam's Plugins page. |
| Android won't start | Run `& "$sdk\emulator\emulator.exe" -list-avds` and check that `pixel36` exists. Also check virtualization support and whether another emulator is using port 5580. |
| **Ready · Screenshots** | Use a browser with H.264 WebCodecs support and make sure another pane isn't already streaming. You can still tap and swipe in screenshot mode. |
| The plugin install fails with a symlink permission error | Check whether the Windows account running Pi Roam can create symbolic links. This is separate from Android or ADB permissions. |

## Develop the plugin

Use Node.js **26.15.1 or newer**. The plugin facets and runtime are at the repository root; tests live in `test/`.

```powershell
git clone https://github.com/leodyversemilla07/pi-roam-android-emulator.git
cd pi-roam-android-emulator
npm ci --ignore-scripts
npm run check
npm test
```

The server verifies the target AVD before using ADB. The live stream and input run through Pi Roam's owner-only connection; the plugin uses a temporary loopback ADB tunnel, not a separate public port. The bundled scrcpy server in `scrcpy/` is ready to use without a runtime download. See [third-party notices](THIRD-PARTY-NOTICES.md) for its source and license.
