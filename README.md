# DroidCapture

Take screenshots and record the screen of your Android phone from VS Code. Files are saved to a `DroidCapture` folder in your Downloads, or anywhere you choose.

DroidCapture works with a physical phone through Android Debug Bridge (ADB). It does not mirror or control the phone, and needs no app on it. Emulators are not listed.

![DroidCapture in VS Code: connect a phone, take a screenshot, see it in capture history](docs/demo-desktop.gif)

## Requirements

- VS Code 1.90 or later
- [Android SDK Platform-Tools](https://developer.android.com/tools/releases/platform-tools), which contain ADB
- Android 5.0 or later

DroidCapture looks for ADB in `PATH`, then `ANDROID_HOME`, then the default Android Studio SDK folder. If yours is elsewhere, set `droidCapture.adbPath`.

## Connect a phone

First enable developer options: open **Settings > About phone** and tap **Build number** seven times. The exact location varies by manufacturer.

**USB**

1. Turn on **USB debugging** in Developer options.
2. Connect the phone with a data cable.
3. Unlock the phone and accept **Allow USB debugging?**

**Wi-Fi (Android 11 or later)**

1. Connect the phone and computer to the same network.
2. Turn on **Wireless debugging** in Developer options and open it.
3. Tap **Pair device with pairing code**, then run this with the address and code shown:
   ```
   adb pair 192.168.1.20:37123
   ```
4. Or skip the terminal: when no phone is connected, click **Connect with Wi-Fi (no cable)** in the sidebar (or run **DroidCapture: Connect Phone with Wi-Fi**) and enter the IP address, pairing port, pairing code and connection port from the phone.
5. If the phone does not appear by itself, connect to the address on the main Wireless debugging screen. Its port differs from the pairing port:
   ```
   adb connect 192.168.1.20:41234
   ```

## Use it

Open DroidCapture from the Activity Bar and select a phone. A phone is selected for you when only one is connected.

![Recording the phone screen from the DroidCapture sidebar](docs/demo-phone.gif)

- **Take Screenshot** saves a file such as `Downloads/DroidCapture/Screenshot_2026-12-23_13-45-20.png`.
- **Start Recording** shows a timer in the sidebar and in the status bar. Click either stop control to save `Recording_….mp4` in the same folder.
- **Capture history** lists the captures in that folder, from all your projects. Click one to open it. Hover for copy, reveal and delete.

| Command | Windows and Linux | macOS |
| --- | --- | --- |
| DroidCapture: Take Screenshot | `Ctrl+K Alt+S` | `Cmd+K Alt+S` |
| DroidCapture: Start Recording / Stop Recording | `Ctrl+K Alt+R` | `Cmd+K Alt+R` |
| DroidCapture: Refresh Devices | | |
| DroidCapture: Select Device | | |
| DroidCapture: Open Captures Folder | | |
| DroidCapture: Open Settings | | |
| DroidCapture: Show Log | | |

### Change where captures are saved

In the sidebar, click **Capture folder** under Settings, then pick Downloads, any other folder, or a `captures` folder inside the open project. Existing captures stay where they are. If you save inside a project, you may want to add `captures/` to its `.gitignore`.

## Settings

| Setting | Default | |
| --- | --- | --- |
| `droidCapture.adbPath` | `adb` | `adb` to find it automatically, or an absolute path. A workspace cannot set this. |
| `droidCapture.captureFolder` | empty | Empty for `Downloads/DroidCapture`, a full path, or a path relative to the open project. |
| `droidCapture.recordingBitRate` | `8000000` | Bits per second, from 100000 to 200000000. |

## If a recording is interrupted

If the phone disconnects or VS Code closes while recording, the video usually stays on the phone. DroidCapture offers to recover it when the phone is connected again.

## Limitations

- Recordings stop after 3 minutes, the limit of Android's `screenrecord`. The video is saved automatically.
- Recordings have no audio.
- Android only records a frame when the screen changes, so a video that ends on a still screen is shorter than the timer showed.
- Rotating the phone while recording can cut off the picture.
- Apps can block capture of secure screens, such as banking apps. These come out black or fail.
- Some phones cannot record at their full resolution or at high bitrates, and some manufacturers remove `screenrecord`.
- In a multi-root workspace, a relative capture folder uses the first folder.
- In Remote - SSH, WSL and containers, the extension runs on the remote side, so ADB there must be able to see the phone.
- Linux: USB access may need the Android udev rules. Copying images needs `wl-clipboard` or `xclip`.

## Troubleshooting

Run **DroidCapture: Show Log** to see each ADB command and its errors.

- **No device:** run `adb devices -l` in a terminal. If the phone is missing there too, try another cable or port.
- **Unauthorized:** unlock the phone and accept the prompt. If there is none, use **Revoke USB debugging authorizations** in Developer options and reconnect.
- **Offline:** reconnect the cable, or turn Wireless debugging off and on.

## Development

Needs Node.js 22 or later.

```
npm install
npm test                  # unit tests, against a scripted ADB
npm run test:integration  # runs in VS Code; set VSCODE_PATH to use an installed copy
npm run package           # creates droidcapture-<version>.vsix
```

Press `F5` in VS Code to run the extension in a new window.

`src/adb` talks to the device, `src/services` handles files and settings, `src/commands` holds the user actions, and `src/providers` with `media` is the sidebar. Only `AdbManager` starts ADB processes.

### How recordings are stopped

`screenrecord` writes the MP4 index only when it ends by itself or receives SIGINT or SIGHUP. Killing it, or signalling it twice, leaves an unplayable file. DroidCapture therefore:

1. starts it with `echo PID=$$; exec screenrecord …`, so its exact process ID is known;
2. stops it with a single `kill -2 <pid>`;
3. waits for it to exit, then pulls the file;
4. checks that the MP4 index is present before saving it, and only then deletes the phone's copy.

### Tested on hardware

Checked over USB on one phone, a vivo I2508 with Android 17, from Windows 11: detection, screenshots, stopping a recording by hand, the 3-minute limit, recovery after a shutdown, and losing the ADB process while recording.

Checked over Wi-Fi on the same phone and computer: pairing and connecting with **Connect with Wi-Fi (no cable)**, then taking a screenshot.

Not checked on hardware yet: recording over Wi-Fi, physically unplugging the phone while recording, other phones and Android versions, macOS and Linux. The automated tests use a scripted ADB.

## License

[MIT](https://opensource.org/license/mit) © 2026 Lucaura Infotech.

The sidebar uses Microsoft's [Codicons](https://github.com/microsoft/vscode-codicons), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
