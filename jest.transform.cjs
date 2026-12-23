// Jest transformer backed by esbuild (already a devDependency).
// esbuild-jest's Babel step cannot handle type-only imports used in
// src/generators/*, which made those modules untestable from Jest.
const { transformSync } = require('esbuild');

module.exports = {
  process(sourceText, sourcePath) {
    const { code, map } = transformSync(sourceText, {
      loader: sourcePath.endsWith('.tsx') ? 'tsx' : 'ts',
      format: 'cjs',
      target: 'node22',
      sourcemap: true,
      sourcefile: sourcePath,
    });
    return { code, map };
  },
};
