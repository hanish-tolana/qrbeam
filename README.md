<p align="center">
  <img src="app/icons/icon-192.png" alt="QR Beam icon" width="96" height="96">
</p>

<h1 align="center">QR Beam</h1>

<p align="center">
  Send text and small files between your phone and your computer using animated QR codes.<br>
  No internet, no cable, no Bluetooth, no account. Nothing is uploaded anywhere.
</p>

<p align="center">

[![Watch the 38-second explainer](docs/preview.gif)](https://hanish-tolana.github.io/qrbeam/media/explainer.mp4)

</p>

## Use it now

**https://hanish-tolana.github.io/qrbeam/**

Open it on both devices. It runs in any modern browser on Android, iPhone, Windows, Mac and Linux. After the first visit it also works offline, and you can add it to your home screen.

## Download

Prefer a desktop app? Download it from the [latest release](https://github.com/hanish-tolana/qrbeam/releases/latest):

| System  | Download |
| ------- | -------- |
| Windows | [QRBeam-Windows-Setup.exe](https://github.com/hanish-tolana/qrbeam/releases/latest/download/QRBeam-Windows-Setup.exe) |
| Mac (Apple silicon and Intel) | [QRBeam-Mac.dmg](https://github.com/hanish-tolana/qrbeam/releases/latest/download/QRBeam-Mac.dmg) |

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
- **Any camera can read short text**: text up to 800 bytes is also shown as one ordinary QR code, so a phone without QR Beam can scan it with its normal camera app.
- **Automatic compression** for text and other compressible data.
- **Checked delivery**: every transfer carries a CRC-32 checksum, so what you receive is exactly what was sent.
- **Speed and code size controls**, pause, full screen, and Stop with Undo. A frame counter and a loop timer show exactly what is on screen.
- **Lock-on viewfinder**: four corner brackets jump to the QR code the camera has found and follow it, so you can see at a glance that it is reading.
- **Live progress** on the receiver: a ring with one segment per code that lights up as each one arrives, plus percentage, codes per second and elapsed time.
- **Download or share** the received file (sharing uses your phone's share sheet where supported), or copy received text.
- **Clear camera problems**: no camera, permission blocked or an insecure page each get their own screen with the steps to fix it.
- **Feels like a native app**: Apple-style frosted and "liquid" glass, light and dark mode, keyboard accessible, works on small phone screens, and respects "reduce motion".
- **Works offline** after the first visit.

## How to use

**Computer → phone**

1. Open QR Beam on both devices.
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

QR Beam has no server. The web page is static files hosted on GitHub Pages. The data you send is turned into QR codes on your screen and read by the other device's camera. It is never uploaded, logged or stored anywhere else. The camera picture is processed on the receiving device only and is never saved. The app makes no network requests of its own: no analytics, no trackers, no fonts or scripts from other sites.

## How it works

1. The sender reads the text or file into memory and, if it helps, compresses it with `deflate-raw`.
2. The data is cut into chunks. Each chunk becomes one QR code in binary (byte) mode with an 11-byte header: the magic bytes `QB`, a format version, a random 4-byte session id, the total number of codes, and the code's index.
3. An extra info code (index `0xFFFF`) holds a small JSON description: text or file, file name, type, sizes, whether it was compressed, the CRC-32 checksum and the number of codes. It appears after every four data codes.
4. The codes loop on screen on a `<canvas>` at the chosen speed. The code sizes are fixed QR versions: Small = version 10 (error correction M, 202 bytes per code), Medium = version 15 (M, 401 bytes), Large = version 22 (L, 992 bytes).
5. The receiver grabs camera frames, scales them down, and decodes them with jsQR in a Web Worker. Frames from the same session are collected until every index and the info code have arrived.
6. The data is joined, decompressed and checked against the size and CRC-32. Only then is it shown or offered for download. Received file names are cleaned so they are safe to save, and received text is only ever displayed as plain text.

If the sender switches to another transfer (for example by changing the code size), the receiver notices the new session id and switches over after a few seconds, or right away with the **Switch to it** button.

## Run it locally

The web app is plain HTML, CSS and JavaScript in the `app/` folder. There is no build step. `app/glass.css` with
`app/fx.js` is the glass design system the interface is built on, and `app/geometry.js` maps the QR code's corners
from the camera picture onto the viewfinder for the lock-on brackets.

```sh
python -m http.server 8080 -d app
# or
npx serve app
```

Then open http://localhost:8080. To test receiving on a phone you need https (or localhost), because browsers only give camera access to secure pages.

## Build the desktop apps

```sh
npm install
npm start          # run the desktop app
npm run dist       # build an installer for your system into dist/
```

The installers on the Releases page are built automatically by GitHub Actions on Windows and macOS whenever a version tag such as `v1.0.0` is pushed.

## Tests

```sh
npm test
```

The 29 tests need no dependencies. They cover the frame format, chunking and reassembly (shuffled, duplicated and missing codes), session switching, metadata limits, file-name cleaning and the integrity check. They also run a full end-to-end round trip without a camera for every code size: data → QR code → pixels → jsQR → data, byte for byte, and check the lock-on geometry against the corners jsQR reports.

## Explainer video

The video at the top is made from a web page in `media/` that uses the app's own styles, with real QR Beam codes.
See [media/README.md](media/README.md) to re-render it.

## Credits

- [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) by Kazuhiko Arase (MIT) creates the QR codes.
- [jsQR](https://github.com/cozmo/jsQR) (Apache-2.0) reads them.

Both are included unchanged in `app/vendor/` with their licenses. QR Code is a registered trademark of DENSO WAVE INCORPORATED.

## License

[MIT](LICENSE) © 2026 hanish-tolana. The bundled Inter typeface (`app/fonts/`) is under the SIL Open Font License, see
[app/fonts/OFL.txt](app/fonts/OFL.txt). On Apple devices the app uses the system font instead.
