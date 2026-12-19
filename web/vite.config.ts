import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));
const index = resolve(root, 'index.html');
const remote = resolve(root, 'remote.html');

function pruneLegacyKatexFonts(): Plugin {
  return {
    name: 'prune-legacy-katex-fonts',
    generateBundle(_options, bundle) {
      for (const [fileName, chunk] of Object.entries(bundle)) {
        if (/^assets\/KaTeX_.*\.(woff|ttf)$/.test(fileName)) {
          delete bundle[fileName];
          continue;
        }
        if (
          chunk.type === 'asset' &&
          fileName.endsWith('.css') &&
          typeof chunk.source === 'string'
        ) {
          chunk.source = chunk.source.replace(
            /,url\([^)]*KaTeX_[^)]*\.(?:woff|ttf)\)\s*format\(["'](?:woff|truetype)["']\)/g,
            '',
          );
        }
      }
    },
  };
}

// Both startup pages share the prefetch, socket and theme initialization.
function remotePage(): Plugin {
  return {
    name: 'wedit-remote-page',
    apply: 'build',
    enforce: 'pre',
    resolveId(id) {
      if (id === remote) return remote;
    },
    load(id) {
      if (id === remote) {
        return readFileSync(index, 'utf8')
          .replace(
            '<html ',
            '<html data-web-sources="__WEDIT_SOURCES__" data-web-timeout="__WEDIT_TIMEOUT__" data-read-only="__WEDIT_READ_ONLY__" ',
          )
          .replace('/src/entry.ts', '/src/remote-entry.ts');
      }
    },
  };
}

export default defineConfig({
  root,
  base: './',
  plugins: [pruneLegacyKatexFonts(), remotePage()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    // Keep embedded chunk paths and repeated import URLs compact.
    rolldownOptions: {
      input: { index, remote },
      output: { chunkFileNames: 'assets/[hash].js' },
    },
  },
  server: {
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3456',
        changeOrigin: true,
      },
      '/ws': {
        target: 'ws://127.0.0.1:3456',
        ws: true,
        changeOrigin: false,
      },
    },
  },
});
