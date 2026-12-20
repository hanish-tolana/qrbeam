// Opens the real desktop app, waits for the page to settle, and fails if anything went wrong:
// a script error, a file that did not load, or a crashed window.   npx electron scripts/smoke.cjs
'use strict';

const { app, systemPreferences } = require('electron');
const path = require('node:path');

const problems = [];
let loaded = false;

app.on('web-contents-created', (_event, wc) => {
  wc.on('console-message', (event) => {
    if (event.level === 'error' || event.level === 3) problems.push(`console error: ${event.message}`);
  });
  wc.on('did-fail-load', (_e, code, desc, url) => problems.push(`failed to load ${url} (${code} ${desc})`));
  wc.on('render-process-gone', (_e, details) => problems.push(`window crashed (${details.reason})`));
  wc.on('preload-error', (_e, _p, error) => problems.push(`preload error: ${error.message}`));
  wc.on('did-finish-load', () => {
    loaded = true;
    setTimeout(async () => {
      try {
        const state = await wc.executeJavaScript(
          `({ title: document.title, text: document.body.innerText.trim().length, broken: [...document.images].filter((i) => i.complete && !i.naturalWidth).map((i) => i.getAttribute('src')) })`,
        );
        if (!state.title) problems.push('the page has no title');
        if (state.text < 50) problems.push('the page is almost empty');
        for (const src of state.broken) problems.push(`image did not load: ${src}`);
      } catch (e) {
        problems.push(`could not inspect the page: ${e.message}`);
      }
      finish();
    }, 4000);
  });
});

process.on('uncaughtException', (e) => {
  problems.push(`main process error: ${e.message}`);
  finish();
});

function finish() {
  if (!loaded) problems.push('the window never finished loading');
  if (problems.length) {
    console.error(`Desktop smoke test failed:\n${problems.map((p) => `  x ${p}`).join('\n')}`);
    app.exit(1);
  } else {
    console.log('Desktop smoke test passed: the app opened with no errors');
    app.exit(0);
  }
}

setTimeout(finish, 45000); // never hang a CI job

// On a Mac the app asks for camera access before it opens its window. Nobody can answer that
// question on a test machine, so answer "no" here; the app must still open without the camera.
if (systemPreferences.askForMediaAccess) systemPreferences.askForMediaAccess = async () => false;

require(path.join(__dirname, '..', 'desktop', 'main.cjs'));
