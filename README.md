# Pi Roam Android Emulator

Open and control your Android virtual device beside the conversation, without Android Studio or a separate browser tab.

## Open the emulator

1. In a Pi Roam Coding session, open the **+** menu beside the pane tabs.
2. Choose **Android Emulator**.
3. Select **Start** if Android is offline. Wait for **Live video**, then click to tap or drag to swipe. Use the pane's **Back**, **Home**, and **Recents** controls to navigate. If live video is unavailable, the pane shows **Ready · Screenshots** and still accepts input.
4. Select **Stop** in the pane when you're done. Closing the pane stops mirroring and leaves Android running.

## Requirements

- Pi Roam 1.12 and a signed-in Pi owner.
- Android SDK platform-tools (`adb`) and Android Emulator on the same Windows machine as the Pi Roam server. The plugin checks the SDK environment and the standard Windows SDK location.
- An Android Virtual Device named `pixel36`. This installation uses the Pixel 7 profile and the Android 16 (API 36) Google APIs x86_64 system image.
- Free local Android emulator console/ADB ports 5580 and 5581.

Live video uses H.264 and requires WebCodecs support in the browser. One pane at a time can hold the live stream; other panes can still use screenshots. Video and input use the existing Pi Roam connection and are restricted to the signed-in owner. The plugin opens a temporary loopback ADB tunnel for scrcpy while streaming; it does not create a separate web server or expose an emulator port to the network.

The plugin controls one local AVD. It does not create AVDs, install APKs, or stream audio.

## License

The plugin is licensed under the [MIT License](LICENSE). The bundled scrcpy server is licensed separately under [Apache 2.0](vendor/scrcpy/LICENSE). See [scrcpy source and attribution](vendor/scrcpy/SOURCE.txt) and the [pi-roam-android MIT notice](vendor/scrcpy/NOTICE-pi-roam-android-MIT).
