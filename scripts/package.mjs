import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const targetArg = process.argv.find((arg) => arg.startsWith('--target='));
const target = targetArg ? targetArg.slice('--target='.length) : 'chrome';

if (target !== 'chrome' && target !== 'firefox' && target !== 'all') {
  throw new Error(`Unsupported package target "${target}". Expected "chrome", "firefox", or "all".`);
}

const DIST_DIR = path.resolve('dist');
const DIST_FIREFOX_DIR = path.resolve('dist-firefox');
const RELEASE_DIR = path.resolve('release');

const packageChrome = target === 'chrome' || target === 'all';
const packageFirefox = target === 'firefox' || target === 'all';

const baseManifest = JSON.parse(fs.readFileSync('manifest.json', 'utf8'));
const version = baseManifest.version;
const storeZipName = `snapcopy-v${version}.zip`;
const betaZipName = `snapcopy-beta-v${version}.zip`;
const firefoxXpiName = `snapcopy-firefox-v${version}.xpi`;
const sourceZipName = `snapcopy-source-v${version}.zip`;
const outStoreZip = path.join(RELEASE_DIR, storeZipName);
const outBetaZip = path.join(RELEASE_DIR, betaZipName);
const outFirefoxXpi = path.join(RELEASE_DIR, firefoxXpiName);
const outSourceZip = path.join(RELEASE_DIR, sourceZipName);

const BUILD_FIREFOX_TEXT = `SnapCopy v${version} — Firefox Build Reproduction Steps (AMO Review)
=================================================================

Environment
-----------
- Deno 2.x (recommended) OR Node.js 20+ with npm

Exact Commands (from this source archive root)
----------------------------------------------
Using Deno:
  deno install --allow-scripts=npm:esbuild
  deno task build:firefox

Using Node.js:
  npm install
  npm run build:firefox

Output
------
- Built Firefox MV3 extension: dist-firefox/
- Manifest: dist-firefox/manifest.json
- All bundled JS is compiled by esbuild directly from src/ (no hand-edited minified code).
`;

const HOW_TO_INSTALL_TEXT = `SnapCopy v${version} — Closed Beta Install Guide
=============================================

Works on Google Chrome, Microsoft Edge, Brave, and Arc.
No coding tools or paid store accounts required.

First-Time Install (4 steps)
----------------------------
1. Unzip "${betaZipName}" into a permanent folder you won't delete
   (for example: Documents/SnapCopy).
   Do NOT load it from inside a temporary ZIP preview window.

2. Open your browser's extensions page:
   - Chrome: chrome://extensions/
   - Edge:   edge://extensions/
   - Brave:  brave://extensions/

3. Turn ON "Developer mode"
   (top-right switch in Chrome/Brave, left sidebar in Edge).

4. Click "Load unpacked" and select the inner "snapcopy" folder
   (the folder that contains manifest.json).

Tip: Click the puzzle-piece icon in your toolbar and pin SnapCopy.

How to Update Later
-------------------
1. Unzip the new release and overwrite the files inside your existing
   "snapcopy" folder.
2. Go to chrome://extensions/ (or edge://extensions/) and click the
   Reload (circular arrow) icon on the SnapCopy card.
All of your Saved Sites, theme setting, and cached OCR models stay intact!

First-Time OCR Note
-------------------
Page unlocking, element copy, and screenshots work 100% offline.
The first time you run "Select Text (OCR)", SnapCopy downloads the open-source
language model (~8-17 MB) once and caches it offline in your browser.
`;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function collectFiles(dir, base = dir) {
  const entries = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      entries.push(...collectFiles(full, base));
    } else if (entry.isFile()) {
      entries.push({
        relPath: path.relative(base, full).split(path.sep).join('/'),
        data: fs.readFileSync(full),
      });
    }
  }
  return entries.sort((a, b) => a.relPath.localeCompare(b.relPath));
}

function createZip(entries) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.relPath, 'utf8');
    const rawData = entry.data;
    const compressed = zlib.deflateRawSync(rawData, { level: 9 });
    const crc = crc32(rawData);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0x5421, 12); // mod date
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(rawData.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localChunks.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x5421, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(rawData.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralChunks.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, centralDir, eocd]);
}

const SOURCE_EXCLUDE_DIRS = new Set([
  'node_modules',
  'dist',
  'dist-firefox',
  'release',
  'tests',
  '.git',
]);
const SOURCE_EXCLUDE_FILES = new Set(['deno.lock', '.DS_Store', 'Thumbs.db']);

function collectSourceFiles(dir, base = dir) {
  const entries = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SOURCE_EXCLUDE_DIRS.has(entry.name)) continue;
      entries.push(...collectSourceFiles(full, base));
    } else if (entry.isFile()) {
      if (SOURCE_EXCLUDE_FILES.has(entry.name) || entry.name.endsWith('.log')) continue;
      entries.push({
        relPath: path.relative(base, full).split(path.sep).join('/'),
        data: fs.readFileSync(full),
      });
    }
  }
  return entries.sort((a, b) => a.relPath.localeCompare(b.relPath));
}

fs.mkdirSync(RELEASE_DIR, { recursive: true });

if (packageChrome) {
  if (!fs.existsSync(path.join(DIST_DIR, 'manifest.json'))) {
    throw new Error('dist/manifest.json not found. Run build before packaging.');
  }
  const distFiles = collectFiles(DIST_DIR);

  // 1. Clean store-ready ZIP (extension files at archive root)
  const storeZipBuffer = createZip(distFiles);
  fs.writeFileSync(outStoreZip, storeZipBuffer);
  console.log(`Packaged ${distFiles.length} files into ${outStoreZip} (${storeZipBuffer.length} bytes)`);

  // 2. Friend-friendly beta ZIP (snapcopy/ folder + HOW_TO_INSTALL.txt)
  const betaEntries = [
    { relPath: 'HOW_TO_INSTALL.txt', data: Buffer.from(HOW_TO_INSTALL_TEXT, 'utf8') },
    ...distFiles.map((f) => ({ relPath: `snapcopy/${f.relPath}`, data: f.data })),
  ];
  const betaZipBuffer = createZip(betaEntries);
  fs.writeFileSync(outBetaZip, betaZipBuffer);
  console.log(`Packaged ${betaEntries.length} files into ${outBetaZip} (${betaZipBuffer.length} bytes)`);
}

if (packageFirefox) {
  if (!fs.existsSync(path.join(DIST_FIREFOX_DIR, 'manifest.json'))) {
    throw new Error('dist-firefox/manifest.json not found. Run build:firefox before packaging.');
  }
  const firefoxFiles = collectFiles(DIST_FIREFOX_DIR);

  // 3. Firefox/Gecko XPI package (extension files at archive root)
  const xpiBuffer = createZip(firefoxFiles);
  fs.writeFileSync(outFirefoxXpi, xpiBuffer);
  console.log(`Packaged ${firefoxFiles.length} files into ${outFirefoxXpi} (${xpiBuffer.length} bytes)`);

  // 4. AMO reviewer source archive (unminified source + build instructions)
  const sourceEntries = [
    { relPath: 'BUILD_FIREFOX.txt', data: Buffer.from(BUILD_FIREFOX_TEXT, 'utf8') },
    ...collectSourceFiles(path.resolve('.')),
  ];
  const sourceZipBuffer = createZip(sourceEntries);
  fs.writeFileSync(outSourceZip, sourceZipBuffer);
  console.log(`Packaged ${sourceEntries.length} files into ${outSourceZip} (${sourceZipBuffer.length} bytes)`);
}
