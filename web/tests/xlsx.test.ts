import { expect, test } from 'bun:test';
import { visibleRegion } from '../src/extensions/sheet-grid.ts';
import { extensions } from '../src/extensions/index.ts';
import { resolvePreview } from '../src/viewer.ts';
import type { ReadOnlyFile } from '../src/api.ts';

test('XLSX matches the full catalog without claiming other ZIP or editable files', () => {
  const file: ReadOnlyFile = {
    kind: 'binary', read_only: true, filename: 'Report.XLSX', path: '/Report.XLSX',
    version: 'v1', size: 100, asset_key: 'key', mtime_ms: 1, mime: 'application/zip',
  };
  const match = (props: Partial<ReadOnlyFile>) => resolvePreview({ ...file, ...props }, extensions)?.id;
  expect(resolvePreview(file)).toBeUndefined();
  expect(match({})).toBe('xlsx');
  expect(match({ mime: 'application/octet-stream' })).toBe('xlsx');
  expect(match({ mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', filename: 'a.bin' })).toBe('xlsx');
  expect(match({ filename: 'report.docx' })).toBe('docx');
  for (const filename of ['data.zip', 'data.xls', 'data.xlsm', 'data.ods']) {
    expect(match({ filename })).toBeUndefined();
  }
  expect(match({ kind: 'text' })).toBeUndefined();
  expect(match({ mime: 'image/png' })).toBe('image');
});

test('a viewport near AZ100000 includes the last cell and stays bounded', () => {
  const sheet = { name: 'Large', rows: 100000, cols: 52 };
  const region = visibleRegion(1, sheet, {
    scrollTop: 100001 * 28 - 420, scrollLeft: 52 * 144 + 72 - 720, clientWidth: 720, clientHeight: 420,
  });
  expect(region.row + region.rows).toBe(sheet.rows);
  expect(region.col + region.cols).toBe(sheet.cols);
  expect(region.rows * region.cols).toBeLessThan(200);
});
