import fs from 'node:fs';
import path from 'node:path';
import esbuild from 'esbuild';
import { buildFirefoxManifest } from './scripts/manifest-transform.mjs';

const watch = process.argv.includes('--watch');
const targetArg = process.argv.find((arg) => arg.startsWith('--target='));
const target = targetArg ? targetArg.slice('--target='.length) : 'chrome';

if (target !== 'chrome' && target !== 'firefox') {
  throw new Error(`Unsupported build target "${target}". Expected "chrome" or "firefox".`);
}

const isFirefox = target === 'firefox';
const DIST = path.resolve(isFirefox ? 'dist-firefox' : 'dist');

function verifyUnlockCssParity() {
  const cssFile = fs.readFileSync('src/engine/unlock.css', 'utf8').replace(/\r\n/g, '\n');
  const tsFile = fs.readFileSync('src/engine/css.ts', 'utf8').replace(/\r\n/g, '\n');
  if (!tsFile.includes(cssFile)) {
    throw new Error('src/engine/unlock.css and src/engine/css.ts are out of sync');
  }
}

function copyFile(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

function copyStaticAssets() {
  verifyUnlockCssParity();
  if (!watch) {
    fs.rmSync(DIST, { recursive: true, force: true });
  }
  fs.mkdirSync(DIST, { recursive: true });

  if (isFirefox) {
    const chromeManifest = JSON.parse(fs.readFileSync('manifest.json', 'utf8'));
    const firefoxManifest = buildFirefoxManifest(chromeManifest);
    fs.writeFileSync(
      path.join(DIST, 'manifest.json'),
      JSON.stringify(firefoxManifest, null, 2) + '\n',
    );
  } else {
    copyFile('manifest.json', path.join(DIST, 'manifest.json'));
  }

  copyFile('LICENSE', path.join(DIST, 'LICENSE'));
  copyFile('src/popup/popup.html', path.join(DIST, 'popup.html'));
  copyFile('src/popup/popup.css', path.join(DIST, 'popup.css'));
  copyFile('src/viewer/viewer.html', path.join(DIST, 'viewer.html'));
  copyFile('src/viewer/viewer.css', path.join(DIST, 'viewer.css'));
  copyFile('src/welcome/welcome.html', path.join(DIST, 'welcome.html'));
  copyFile('src/welcome/welcome.css', path.join(DIST, 'welcome.css'));
  copyFile('src/lens/lens.html', path.join(DIST, 'lens.html'));
  if (!isFirefox) {
    copyFile('src/ocr/offscreen.html', path.join(DIST, 'offscreen.html'));
  }
  copyFile('src/engine/unlock.css', path.join(DIST, 'engine/unlock.css'));

  for (const size of [16, 32, 48, 128]) {
    copyFile(
      `assets/icons/icon-${size}.png`,
      path.join(DIST, `icons/icon-${size}.png`),
    );
  }

  const ortDist = path.resolve('node_modules/onnxruntime-web/dist');
  const runtimeFiles = isFirefox
    ? ['ort-wasm-simd-threaded.wasm', 'ort-wasm-simd-threaded.mjs']
    : ['ort-wasm-simd-threaded.jspi.wasm', 'ort-wasm-simd-threaded.jspi.mjs'];

  for (const runtimeFile of runtimeFiles) {
    const src = path.join(ortDist, runtimeFile);
    if (!fs.existsSync(src)) {
      throw new Error(`Missing onnxruntime-web runtime file: ${src}`);
    }
    copyFile(src, path.join(DIST, 'ocr', runtimeFile));
  }
}

const sharedOptions = {
  bundle: true,
  minify: !watch,
  platform: 'browser',
  target: isFirefox ? ['firefox128'] : ['chrome114'],
  sourcemap: false,
  logLevel: 'info',
  define: {
    __SNAPCOPY_TARGET__: JSON.stringify(target),
  },
  ...(isFirefox
    ? {
        alias: {
          'onnxruntime-web/jspi': 'onnxruntime-web/wasm',
        },
      }
    : {}),
};

const buildConfigs = [
  {
    ...sharedOptions,
    entryPoints: ['src/background/index.ts'],
    outfile: path.join(DIST, 'background.js'),
    format: 'esm',
  },
  {
    ...sharedOptions,
    entryPoints: ['src/popup/popup.ts'],
    outfile: path.join(DIST, 'popup.js'),
    format: 'iife',
  },
  {
    ...sharedOptions,
    entryPoints: ['src/viewer/viewer.ts'],
    outfile: path.join(DIST, 'viewer.js'),
    format: 'iife',
  },
  {
    ...sharedOptions,
    entryPoints: ['src/welcome/welcome.ts'],
    outfile: path.join(DIST, 'welcome.js'),
    format: 'iife',
  },
  {
    ...sharedOptions,
    entryPoints: ['src/lens/lens.ts'],
    outfile: path.join(DIST, 'lens.js'),
    format: 'iife',
  },
  {
    ...sharedOptions,
    entryPoints: ['src/ocr/worker.ts'],
    outfile: path.join(DIST, 'ocr/worker.js'),
    format: 'esm',
  },
  ...(isFirefox
    ? []
    : [
        {
          ...sharedOptions,
          entryPoints: ['src/ocr/offscreen.ts'],
          outfile: path.join(DIST, 'offscreen.js'),
          format: 'iife',
        },
      ]),
  {
    ...sharedOptions,
    entryPoints: {
      'engine/runtime': 'src/engine/entries/runtime.ts',
      'engine/auto-standard': 'src/engine/entries/auto-standard.ts',
      'engine/auto-force': 'src/engine/entries/auto-force.ts',
      'engine/picker': 'src/engine/entries/picker.ts',
      'engine/clean-copy': 'src/engine/entries/clean-copy.ts',
      'engine/region-snip': 'src/capture/entries/region-snip.ts',
      'engine/element-capture': 'src/capture/entries/element-capture.ts',
      'engine/fullpage-scroll': 'src/capture/entries/fullpage-scroll.ts',
    },
    outdir: DIST,
    format: 'iife',
  },
];

copyStaticAssets();

if (watch) {
  const contexts = await Promise.all(buildConfigs.map((cfg) => esbuild.context(cfg)));
  await Promise.all(contexts.map((ctx) => ctx.watch()));
  console.log(`Watching SnapCopy files (${target})...`);
} else {
  await Promise.all(buildConfigs.map((cfg) => esbuild.build(cfg)));
}
