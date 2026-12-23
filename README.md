<p align="center">
  <img src="app/icons/icon-192.png" alt="Heliogram icon" width="96" height="96">
</p>

<h1 align="center">Heliogram: offline QR file transfer between phone and PC, and QR code generator</h1>

<p align="center">
  Send text and small files between your phone and your computer using animated QR codes.<br>
  No internet, no cable, no Bluetooth, no account. Nothing is uploaded anywhere.<br>
  Make ordinary QR codes for Wi-Fi, links and contacts too.
</p>

<p align="center">

[![Watch the 40-second explainer](docs/preview.gif)](https://hanish-tolana.github.io/qr-file-transfer/media/explainer.mp4)

</p>

## Use it now

**https://hanish-tolana.github.io/qr-file-transfer/**

Open it on both devices. It runs in any modern browser on Android, iPhone, Windows, Mac and Linux. After the first visit it also works offline, and you can add it to your home screen.

## Download

Prefer a desktop app? Download it from the [latest release](https://github.com/hanish-tolana/qr-file-transfer/releases/latest):

| System  | Download |
| ------- | -------- |
| Windows | [Heliogram-Windows-Setup.exe](https://github.com/hanish-tolana/qr-file-transfer/releases/latest/download/Heliogram-Windows-Setup.exe) |
| Mac (Apple silicon and Intel) | [Heliogram-Mac.dmg](https://github.com/hanish-tolana/qr-file-transfer/releases/latest/download/Heliogram-Mac.dmg) |

The apps are not code-signed yet, so your computer will warn you the first time:

- **Windows:** SmartScreen says "Windows protected your PC". Click **More info**, then **Run anyway**.
- **Mac:** macOS says it can't verify the developer. Open **System Settings → Privacy & Security**, scroll down and click **Open Anyway**.

## What it is for

- Getting a link, address, note or Wi-Fi password from your computer onto your phone (or back) without messaging it to yourself.
- Moving a small file (a document, a key, a photo under ~300 KB) on to or off a device that has no network, such as an offline or air-gapped computer.
- Situations where you don't want to sign in to anything or send data through a cloud service.

## Features

- **Send text or a file**, up to 5 MB, from either side.
- **Animated QR codes**: the data is split into many QR codes shown one after another in a loop. The receiver collects them in any order. Missed codes are simply picked up on the next loop.
- **Any camera can read short text**: text up to 800 bytes is also shown as one ordinary QR code, so a phone without Heliogram can scan it with its normal camera app.
- **QR code generator**: links, Wi-Fi, contacts, text, email, phone, SMS and calendar events. Choose the colour, soft corners
  and how much damage the code survives, then save it as PNG or SVG, copy it or print it. The codes hold the information
  itself, so they never expire and nobody can track the scans.
- **Read a QR code from a picture**, for example a screenshot.
- **Automatic compression** for text and other compressible data.
- **Checked delivery**: every transfer carries a CRC-32 checksum, so what you receive is exactly what was sent.
- **Speed and code size controls**, pause, full screen, and Stop with Undo. A frame counter and a loop timer show exactly what is on screen.
- **Lock-on viewfinder**: four corner brackets jump to the QR code the camera has found and follow it, so you can see at a glance that it is reading.
- **Live progress** on the receiver: a ring with one segment per code that lights up as each one arrives, plus percentage, codes per second and elapsed time.
- **Download or share** the received file (sharing uses your phone's share sheet where supported), or copy received text.
- **Clear camera problems**: no camera, permission blocked or an insecure page each get their own screen with the steps to fix it.
- **Feels like a native app**: Apple-style frosted and "liquid" glass, light and dark mode, keyboard accessible, works on small phone screens, and respects "reduce motion".
- **Quick actions**: press Ctrl+K (⌘K on a Mac) to find any action by typing. Light, dark or automatic colours.
- **Works offline** after the first visit.

## How to use

**Computer → phone**

1. Open Heliogram on both devices.
2. On the computer: choose **Send**, paste text or pick a file, and press **Start beaming**.
3. On the phone: choose **Receive**, press **Start camera**, and point it at the computer screen until it finishes.

**Phone → computer** works the same way the other way round. The computer needs a webcam.

Tips: turn the sending screen's brightness up, hold the camera 20–40 cm away, and keep it steady. If the receiver struggles, choose a smaller **Code size** or a lower **Speed** on the sender.

## Speed and limits

QR codes are a slow way to move data, and the speed depends mostly on the receiving camera:

- As a rough guide, expect **1–5 KB per second**. A short text arrives instantly; a 100 KB file takes around half a minute to a minute.
- Files are limited to **5 MB**. Above 300 KB the app warns you how long one loop will take.
- The receiving page needs camera access, which browsers only allow on secure (https) pages. The hosted version above is secure.
- Very old browsers without `CompressionStream` can still send, but cannot receive compressed transfers from newer ones.

## Privacy

Heliogram has no server. The web page is static files hosted on GitHub Pages. The data you send is turned into QR codes on your screen and read by the other device's camera. It is never uploaded, logged or stored anywhere else. The camera picture is processed on the receiving device only and is never saved. The app makes no network requests of its own: no analytics, no trackers, no fonts or scripts from other sites.

## How it works

1. The sender reads the text or file into memory and, if it helps, compresses it with `deflate-raw`.
2. The data is cut into chunks. Each chunk becomes one QR code in binary (byte) mode with an 11-byte header: the magic bytes `QB`, a format version, a random 4-byte session id, the total number of codes, and the code's index.
3. An extra info code (index `0xFFFF`) holds a small JSON description: text or file, file name, type, sizes, whether it was compressed, the CRC-32 checksum and the number of codes. It appears after every four data codes.
4. The codes loop on screen on a `<canvas>` at the chosen speed. The code sizes are fixed QR versions: Small = version 10 (error correction M, 202 bytes per code), Medium = version 15 (M, 401 bytes), Large = version 22 (L, 992 bytes).
5. The receiver grabs camera frames, scales them down, and decodes them with jsQR in a Web Worker. Frames from the same session are collected until every index and the info code have arrived.
6. The data is joined, decompressed and checked against the size and CRC-32. Only then is it shown or offered for download. Received file names are cleaned so they are safe to save, and received text is only ever displayed as plain text.

If the sender switches to another transfer (for example by changing the code size), the receiver notices the new session id and switches over after a few seconds, or right away with the **Switch to it** button.

## Credits

- [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) by Kazuhiko Arase (MIT) creates the QR codes.
- [jsQR](https://github.com/cozmo/jsQR) (Apache-2.0) reads them.

Both are included unchanged in `app/vendor/` with their licenses. QR Code is a registered trademark of DENSO WAVE INCORPORATED.

<!-- links -->
## Guides

- [Send files without internet](https://hanish-tolana.github.io/qr-file-transfer/guides/send-files-without-internet.html)
- [Make a Wi-Fi QR code](https://hanish-tolana.github.io/qr-file-transfer/guides/wifi-qr-code.html)

## More free apps

- [Photonym](https://github.com/hanish-tolana/photo-metadata-remover): EXIF Remover & Image Resizer
- [Cadentia](https://github.com/hanish-tolana/subscription-tracker): Subscription Tracker & Renewal Reminder
- [Covenara](https://github.com/hanish-tolana/grc-compliance-tracker): GRC Compliance Tracker
- [Drawgate](https://github.com/hanish-tolana/usb-port-blocker): USB Port Blocker & Data Leak Prevention
- [Hushpoint](https://github.com/hanish-tolana/env-secret-scanner): .env Checker & Secret Scanner
<!-- /links -->

## License

[MIT](LICENSE) © 2026 hanish-tolana. The bundled Inter typeface (`app/fonts/`) is under the SIL Open Font License, see
[app/fonts/OFL.txt](app/fonts/OFL.txt). On Apple devices the app uses the system font instead.
