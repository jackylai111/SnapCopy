/**
 * Transforms the Chromium MV3 manifest into a Firefox/Gecko MV3 manifest
 * (Firefox 128+, ESR, Zen, LibreWolf, Floorp, Waterfox) without mutating the input.
 */
export function buildFirefoxManifest(chromeManifest) {
  const manifest = JSON.parse(JSON.stringify(chromeManifest));

  manifest.background = {
    scripts: ['background.js'],
    type: 'module',
  };

  if (Array.isArray(manifest.permissions)) {
    manifest.permissions = manifest.permissions.filter((perm) => perm !== 'offscreen');
  }

  delete manifest.cross_origin_embedder_policy;
  delete manifest.cross_origin_opener_policy;

  manifest.browser_specific_settings = {
    gecko: {
      id: 'snapcopy@jackylai111.github.io',
      strict_min_version: '128.0',
      data_collection_permissions: {
        required: ['none'],
      },
    },
  };

  return manifest;
}
