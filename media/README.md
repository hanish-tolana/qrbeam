# Explainer video

`explainer.html` is the 38-second explainer as a web page: `explainer.js` draws every frame for a given time, and
`render.mjs` turns it into a video, frame by frame, with a headless browser and ffmpeg. It uses the app's own
`glass.css`, `styles.css` and fonts, so the video always matches the app. Captions only, no voice.

The rendered files live in `app/media/` (`explainer.mp4` and `explainer-poster.jpg`) so the website can show
them, and `docs/preview.gif` is the short preview at the top of the main README.

## Re-render

You need Node.js 20+, Microsoft Edge or Google Chrome, and [ffmpeg](https://ffmpeg.org/) on your `PATH`.

```bash
# from the repository root
npm i --no-save playwright-core

# only if you change the sample file or settings: rebuild the QR frames shown in the video
node media/make-frames.mjs

# a few stills to check first (PNG files in ./stills)
node media/render.mjs media/explainer.html --stills 1.6,7,15.6,19,26.5,35.5 --dir stills --query owner=<username>

# the video, poster and GIF
node media/render.mjs media/explainer.html --out app/media/explainer.mp4 \
  --poster 19 --poster-out app/media/explainer-poster.jpg \
  --gif docs/preview.gif --gif-from 14.4 --gif-to 22.4 --gif-width 640 \
  --query owner=<username>
```

`--query owner=<username>` puts your GitHub user name into the address on the end card
(`<username>.github.io/qrbeam`). `render.mjs` uses Edge by default; to use Chrome instead, change
`channel: 'msedge'` to `channel: 'chrome'` near the top of the file. In Edge and Chrome the floating
"liquid glass" pills bend the picture behind them, like they do in the app.

After rendering, the script prints the video's format and duration and checks for black or frozen frames.

## What the video shows

The QR codes in the video are real QR Beam codes. `make-frames.mjs` encodes the app icon
(`app/icons/icon-192.png`, 17,072 bytes, named `photo.png`) with the app's own `protocol.js` and `qr.js` at the
default settings (Medium code size, 8 codes per second) and saves them in `frames.js`. That makes 43 codes plus
the info frames; one loop takes about 7 seconds (6.75 s).

The numbers in the video come from those settings and are labelled "Example". The receiving phone is drawn by
the page, not filmed: it reads one code per frame shown, skips a few in the first loop and picks them up on the
next one, the way a real camera does. Real transfer times depend on the screen, the camera and the light.
