// The how-to pages: the shared look and the quick-actions menu.
import { initFx } from './fx.js';
import { initSuite } from './suite.js';

initFx({ aurora: false });
initSuite({ id: 'heliogram', commands: [{ label: 'Open Heliogram', hint: "Offline QR File Transfer & QR Code Generator", run: () => location.assign('../') }] });
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  addEventListener('load', () => navigator.serviceWorker.register(new URL('sw.js', import.meta.url)).catch(() => {}));
}
