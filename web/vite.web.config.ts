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
