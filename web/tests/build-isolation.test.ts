import { expect, test } from 'bun:test';
import { build, type Plugin, type UserConfig } from 'vite';
import embedded from '../vite.config.ts';
import full from '../vite.web.config.ts';
import { READ_ONLY_CAPABILITY, WEB_PROTOCOL } from '../src/web-protocol.ts';

// Exercise the real entry graphs without shipping a test format or writing either dist.
const heavy = 'virtual:wedit-heavy-preview';
const fixture: Plugin = {
  name: 'test-extension',
  enforce: 'pre',
  resolveId(id) {
    if (id === heavy) return id;
  },
  load(id) {
    if (id === heavy) return 'export function mount() { console.log("heavy-preview-marker") }';
    if (id.endsWith('/src/extensions/index.ts')) {
      return `export const extensions = [{
        id: 'test-preview', matches: file => file.mime === 'application/x-test',
        load: () => import('${heavy}').then(module => module.mount)
      }]`;
    }
  },
};

async function bundle(config: UserConfig) {
  const result = await build({
    ...config, configFile: false, logLevel: 'silent',
    plugins: [fixture, ...(config.plugins ?? [])],
    build: { ...config.build, write: false },
  });
  const output = Array.isArray(result) ? result[0] : result;
  if (!('output' in output)) throw new Error('Expected a one-shot build');
  return output.output;
}

test('both CLI startup pages exclude all Web-only modules', async () => {
  const files = await bundle(embedded);
  expect(files.map(f => f.fileName)).toEqual(expect.arrayContaining(['index.html', 'remote.html']));
  const modules = files.flatMap(f => f.type === 'chunk' ? Object.keys(f.modules) : []);
  expect(modules.filter(id => id.includes('/src/extensions/') || id.includes(heavy))).toEqual([]);
}, 30_000);

test('full Web manifest starts the editor without importing the heavy renderer', async () => {
  const files = await bundle(full);
  const manifest = files.find(f => f.fileName === 'manifest.json');
  if (manifest?.type !== 'asset') throw new Error('Missing Web manifest');
  const { entry, styles, protocol, capabilities } = JSON.parse(String(manifest.source));
  expect(protocol).toBe(WEB_PROTOCOL);
  expect(capabilities).toContain(READ_ONLY_CAPABILITY);
  expect(styles.length).toBeGreaterThan(0);
  for (const path of styles) expect(files.some(f => './' + f.fileName === path)).toBe(true);

  const chunks = files.filter(f => f.type === 'chunk');
  const main = chunks.find(c => './' + c.fileName === entry)!;
  expect(main.exports).toContain('startEditor');
  const renderer = chunks.filter(c => c.code.includes('heavy-preview-marker'));
  expect(renderer).toHaveLength(1);
  expect(renderer[0].isDynamicEntry).toBe(true);

  // Follow every static dependency, including shared chunks.
  const initial = new Set([main.fileName]);
  const lazy = new Set<string>();
  for (const name of initial) {
    const chunk = chunks.find(c => c.fileName === name)!;
    chunk.imports.forEach(path => initial.add(path));
    chunk.dynamicImports.forEach(path => lazy.add(path));
  }
  expect(initial.has(renderer[0].fileName)).toBe(false);
  expect(lazy.has(renderer[0].fileName)).toBe(true);
}, 30_000);
