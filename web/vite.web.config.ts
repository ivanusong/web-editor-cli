import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, mergeConfig } from 'vite';
import { READ_ONLY_CAPABILITY, WEB_PROTOCOL } from './src/web-protocol.ts';
import pkg from './package.json' with { type: 'json' };
import embedded from './vite.config.ts';

export default mergeConfig(embedded, defineConfig({
  build: {
    outDir: 'dist-web',
    copyPublicDir: false,
    rolldownOptions: {
      input: 'src/extensions/entry.ts',
      preserveEntrySignatures: 'strict',
    },
  },
  plugins: [{
    name: 'wedit-excalidraw-fonts',
    apply: 'build',
    generateBundle() {
      // The SDK resolves its own hashed font filenames relative to the lazy module.
      const root = dirname(fileURLToPath(import.meta.resolve('@excalidraw/excalidraw')));
      for (const path of readdirSync(join(root, 'fonts'), { recursive: true, encoding: 'utf8' })) {
        if (!path.endsWith('.woff2')) continue;
        this.emitFile({
          type: 'asset', fileName: 'assets/fonts/' + path.replaceAll('\\', '/'),
          source: readFileSync(join(root, 'fonts', path)),
        });
      }
    },
  }, {
    name: 'wedit-web-manifest',
    enforce: 'post',
    generateBundle(_, bundle) {
      const entry = Object.values(bundle).find(file => file.type === 'chunk' && file.isEntry);
      if (entry?.type !== 'chunk' || !entry.exports.includes('startEditor')) {
        this.error('Web entry must export startEditor');
      }
      const styles = Array.from(entry.viteMetadata?.importedCss ?? [], file => './' + file);
      if (!styles.length) this.error('Missing editor styles');
      this.emitFile({
        type: 'asset',
        fileName: 'manifest.json',
        source: JSON.stringify({
          version: pkg.version,
          protocol: WEB_PROTOCOL,
          capabilities: [READ_ONLY_CAPABILITY],
          entry: './' + entry.fileName,
          styles,
        }, null, 2),
      });
    },
  }],
}));
