# Set up Android without Android Studio

The plugin expects a local AVD called `pixel36` on the Windows machine running Pi Roam. If you already have that AVD and the SDK, skip to [installing the plugin](../README.md#install).

## Create the virtual device

1. Download the Windows [Android SDK Command-Line Tools](https://developer.android.com/studio#command-tools). Put them under `cmdline-tools\latest` in your SDK directory so `cmdline-tools\latest\bin\sdkmanager.bat` exists. Set `ANDROID_HOME` if your SDK isn't in `%LOCALAPPDATA%\Android\Sdk`.
2. Run this in PowerShell to install the emulator and create the Pixel 7 AVD with Google APIs for Android 16:

   ```powershell
   $sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { "$env:LOCALAPPDATA\Android\Sdk" }
   $image = 'system-images;android-36;google_apis;x86_64'
   & "$sdk\cmdline-tools\latest\bin\sdkmanager.bat" --licenses
   & "$sdk\cmdline-tools\latest\bin\sdkmanager.bat" 'platform-tools' 'emulator' $image
   & "$sdk\cmdline-tools\latest\bin\avdmanager.bat" create avd --name pixel36 --package $image --device pixel_7
   ```

3. Leave ports **5580** (emulator console) and **5581** (ADB transport) available, or use an existing `pixel36` running on those ports. Install the plugin and choose **+ → Android Emulator → Start** in a Coding session.

## Install an APK

With Android running, open PowerShell and run:

```powershell
$sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { "$env:LOCALAPPDATA\Android\Sdk" }
& "$sdk\platform-tools\adb.exe" -s emulator-5580 install -r .\your-app.apk
```

Open the app from the Android launcher in the pane.

## Install locally on Windows

If Git-source installation fails because Windows doesn't let Pi Roam create a symlink, you can put the checkout directly in the Pi's local plugins folder. Use one installation method, not both. For the default Pi with its standard data directory, run in PowerShell with Git and Node.js 26.15.1 or newer:

```powershell
$plugin = Join-Path $HOME '.config\pi\server\default\plugins\pi-roam-android-emulator'
git clone https://github.com/leodyversemilla07/pi-roam-android-emulator.git $plugin
Set-Location $plugin
npm ci --ignore-scripts
pi-roam apply
```

Check that **Pi Roam Android Emulator** is loaded on the Plugins page. For a Pi using another data directory, use that Pi's `plugins` folder instead. To update this local checkout, run `git pull --ff-only` there, install dependencies again if they changed, and apply. For a Git-source install, use `pi-roam plugin update git:github.com/leodyversemilla07/pi-roam-android-emulator` instead.

## If Android won't start

Run `& "$sdk\emulator\emulator.exe" -list-avds` and check that `pixel36` is listed. Check that no other AVD is using port 5580 and that the machine has [hardware acceleration for the Android Emulator](https://developer.android.com/studio/run/emulator-acceleration). If the pane itself is missing, check that the plugin is loaded and that you're in **Coding**, signed in as the Pi owner.
