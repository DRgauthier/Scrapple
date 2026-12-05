const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { server } = require('../server');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

function httpGet(port, reqPath) {
  return new Promise((resolve, reject) => {
    const req = http.get({ hostname: '127.0.0.1', port, path: reqPath }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks),
        });
      });
    });
    req.on('error', reject);
  });
}

test('PWA manifest.json has required fields and all linked icons exist on disk', () => {
  const manifestPath = path.join(PUBLIC_DIR, 'manifest.json');
  assert.ok(fs.existsSync(manifestPath), 'public/manifest.json must exist');

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.name, 'Scrapple');
  assert.equal(manifest.short_name, 'Scrapple');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.background_color, '#f5efe6');
  assert.equal(manifest.theme_color, '#2c221e');
  assert.equal(manifest.orientation, 'portrait');
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 3, 'manifest must link app icons');

  for (const icon of manifest.icons) {
    assert.ok(icon.src && icon.src.startsWith('/icons/'), `Icon src should be under /icons/: ${icon.src}`);
    const diskPath = path.join(PUBLIC_DIR, icon.src.replace(/^\//, ''));
    assert.ok(fs.existsSync(diskPath), `Linked icon must exist on disk: ${diskPath}`);
    assert.ok(fs.statSync(diskPath).size > 100, `Linked icon must be non-empty: ${diskPath}`);
  }
});

test('index.html includes Apple mobile web app tags, manifest link, and viewport-fit=cover', () => {
  const html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
  assert.match(html, /viewport-fit=cover/);
  assert.match(html, /name="apple-mobile-web-app-capable"\s+content="yes"/);
  assert.match(html, /name="apple-mobile-web-app-status-bar-style"/);
  assert.match(html, /name="apple-mobile-web-app-title"\s+content="Scrapple"/);
  assert.match(html, /name="theme-color"\s+content="#2c221e"/);
  assert.match(html, /rel="manifest"\s+href="\/manifest\.json"/);
  assert.match(html, /rel="apple-touch-icon"/);
});

test('style.css enforces 100dvh viewport lock, overscroll-behavior: none, and touch-action: manipulation', () => {
  const css = fs.readFileSync(path.join(PUBLIC_DIR, 'style.css'), 'utf8');
  assert.match(css, /100dvh/);
  assert.match(css, /overscroll-behavior:\s*none/);
  assert.match(css, /touch-action:\s*manipulation/);
});

test('sw.js caches core shell assets and restricts navigation fallback to document routes', () => {
  const swPath = path.join(PUBLIC_DIR, 'sw.js');
  assert.ok(fs.existsSync(swPath), 'public/sw.js must exist');
  const sw = fs.readFileSync(swPath, 'utf8');
  assert.match(sw, /\/index\.html/);
  assert.match(sw, /\/style\.css/);
  assert.match(sw, /\/app\.js/);
  assert.match(sw, /\/manifest\.json/);
  assert.match(sw, /\/icons\/icon-192\.png/);
  assert.match(sw, /request\.mode === 'navigate' && isAppRoute/);
});

test('HTTP server serves manifest.json, sw.js, and icons with proper status and headers', async () => {
  const testServer = server.listen(0);
  const { port } = testServer.address();

  try {
    const manifestRes = await httpGet(port, '/manifest.json');
    assert.equal(manifestRes.statusCode, 200);
    assert.match(manifestRes.headers['content-type'] || '', /manifest\+json|json/);
    const manifest = JSON.parse(manifestRes.body.toString('utf8'));
    assert.equal(manifest.short_name, 'Scrapple');

    const swRes = await httpGet(port, '/sw.js');
    assert.equal(swRes.statusCode, 200);
    assert.match(swRes.headers['cache-control'] || '', /no-cache/);

    for (const icon of manifest.icons) {
      const iconRes = await httpGet(port, icon.src);
      assert.equal(iconRes.statusCode, 200, `Expected 200 for ${icon.src}`);
      assert.ok(iconRes.body.length > 100, `Expected non-empty body for ${icon.src}`);
    }
  } finally {
    await new Promise((resolve) => testServer.close(resolve));
  }
});
