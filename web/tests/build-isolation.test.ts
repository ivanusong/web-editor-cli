import { expect, test } from 'bun:test';
import { build, type UserConfig } from 'vite';
import embedded from '../vite.config.ts';
import full from '../vite.web.config.ts';
import { READ_ONLY_CAPABILITY, WEB_PROTOCOL } from '../src/web-protocol.ts';

// Matches both flat node_modules and bun's .bun/<pkg>/node_modules layout.
const parserModule = /(?:^|[\\/])node_modules[\\/](?:\.bun[\\/][^\\/]+[\\/]node_modules[\\/])?(?:docx-preview|jszip|@e965[\\/]xlsx|@excalidraw[\\/]excalidraw|react|react-dom)[\\/]/;

async function bundle(config: UserConfig) {
  const result = await build({
    ...config, configFile: false, logLevel: 'silent',
    build: { ...config.build, write: false },
  });
  const output = Array.isArray(result) ? result[0] : result;
  if (!('output' in output)) throw new Error('Expected a one-shot build');
  return output.output;
}

type BuildFiles = Awaited<ReturnType<typeof bundle>>;

function parserModules(chunk: Extract<BuildFiles[number], { type: 'chunk' }>) {
  return Object.keys(chunk.modules).filter(id => parserModule.test(id));
}

test('both CLI startup pages exclude all Web-only modules', async () => {
  const files = await bundle(embedded);
  expect(files.map(f => f.fileName)).toEqual(expect.arrayContaining(['index.html', 'remote.html']));
  const modules = files.flatMap(f => f.type === 'chunk' ? Object.keys(f.modules) : []);
  expect(modules.filter(id => id.includes('/src/extensions/') || parserModule.test(id))).toEqual([]);
}, 30_000);

test('full Web manifest starts the editor without statically importing preview libraries', async () => {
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

  // Follow every static dependency, including shared chunks.
  const initial = new Set<string>();
  const visitStatic = (name: string) => {
    if (initial.has(name)) return;
    initial.add(name);
    const chunk = chunks.find(c => c.fileName === name)!;
    chunk.imports.forEach(visitStatic);
  };
  visitStatic(main.fileName);
  const initialChunks = [...initial].map(name => chunks.find(c => c.fileName === name)!);
  expect(initialChunks.flatMap(parserModules)).toEqual([]);

  // The real extension entry dynamically imports docx.ts, which imports docx-preview -> jszip.
  const dynamic = new Set<string>();
  const queue = initialChunks.flatMap(chunk => chunk.dynamicImports);
  while (queue.length) {
    const name = queue.pop()!;
    if (dynamic.has(name)) continue;
    dynamic.add(name);
    const chunk = chunks.find(c => c.fileName === name)!;
    queue.push(...chunk.imports, ...chunk.dynamicImports);
  }
  const dynamicChunks = [...dynamic].map(name => chunks.find(c => c.fileName === name)!);
  const dynamicParsers = dynamicChunks.flatMap(parserModules);
  expect(dynamicParsers.some(id => id.includes('docx-preview'))).toBe(true);
  expect(dynamicParsers.some(id => id.includes('jszip'))).toBe(true);

  expect(dynamicParsers.some(id => id.includes('@excalidraw/excalidraw'))).toBe(true);
  expect(files.some(f => f.fileName.startsWith('assets/fonts/Excalifont/'))).toBe(true);
  const preview = dynamicChunks.find(c => Object.keys(c.modules).some(id => id.endsWith('/extensions/excalidraw.ts')));
  // Vite must not inline the directory's index.ts as a data URL.
  expect(preview?.code).toMatch(/EXCALIDRAW_ASSET_PATH:\s*new URL\([`'"]\.\/[`'"],\s*import\.meta\.url/);

  // The XLSX parser is bundled into an inline worker inside its lazy chunk.
  const workbook = chunks.find(c => Object.keys(c.modules).some(id => id.includes('xlsx.worker.ts?worker')));
  expect(workbook).toBeDefined();
  expect(dynamic.has(workbook!.fileName)).toBe(true);
  expect(initial.has(workbook!.fileName)).toBe(false);

  const parserChunks = chunks.filter(chunk => chunk.modules && parserModules(chunk).length > 0);
  expect(parserChunks.length).toBeGreaterThan(0);
  for (const chunk of parserChunks) expect(dynamic.has(chunk.fileName)).toBe(true);
}, 30_000);
