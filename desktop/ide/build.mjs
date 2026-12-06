import {build} from 'esbuild';
import {copyFile, mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';

const directory = fileURLToPath(new URL('.', import.meta.url));
await build({
  absWorkingDir: directory,
  entryPoints: {
    editor: 'engine.mjs',
    'editor.worker': 'node_modules/monaco-editor/esm/vs/editor/editor.worker.js'
  },
  outdir: 'dist',
  bundle: true,
  minify: true,
  format: 'esm',
  target: 'es2022',
  loader: {'.ttf': 'file', '.woff2': 'file', '.svg': 'dataurl'},
  assetNames: 'assets/[name]-[hash]',
  legalComments: 'eof'
});
await mkdir(new URL('dist/licenses/', import.meta.url), {recursive: true});
for (const file of ['LICENSE', 'ThirdPartyNotices.txt']) {
  await copyFile(new URL('node_modules/monaco-editor/' + file, import.meta.url),
    new URL('dist/licenses/Monaco-' + file + '.txt', import.meta.url));
}
