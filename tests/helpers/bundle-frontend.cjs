const path = require('node:path');
const { buildSync } = require('esbuild');

function bundleFrontend(exports, external = []) {
  return buildSync({
    stdin: { contents: exports, resolveDir: path.resolve(__dirname, '../../frontend') },
    bundle: true,
    external: ['*.wasm', ...external],
    format: 'iife',
    globalName: 'frontend',
    write: false,
  }).outputFiles[0].text;
}

module.exports = { bundleFrontend };
