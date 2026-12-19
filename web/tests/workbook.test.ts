import { expect, test } from 'bun:test';
import * as XLSX from '@e965/xlsx';
import { openWorkbook } from '../src/extensions/workbook.ts';

function sample(): ArrayBuffer {
  const first = XLSX.utils.aoa_to_sheet([
    ['Name', 'Amount', 'When'],
    ['Alpha', 1234.5, new Date(2024, 0, 31)],
  ], { cellDates: true, dateNF: 'yyyy-mm-dd' });
  // Far sparse cell keeps its coordinate.
  first['AA100'] = { t: 's', v: 'far away' };
  first['!ref'] = 'A1:AA100';
  const second = XLSX.utils.aoa_to_sheet([['only']]);
  const hidden = XLSX.utils.aoa_to_sheet([['secret']]);
  const empty = XLSX.utils.aoa_to_sheet([]);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, first, 'Data');
  XLSX.utils.book_append_sheet(book, second, 'Second');
  XLSX.utils.book_append_sheet(book, hidden, 'Hidden');
  XLSX.utils.book_append_sheet(book, empty, 'Empty');
  book.Workbook = { Sheets: [
    { name: 'Data', Hidden: 0 },
    { name: 'Second', Hidden: 0 },
    { name: 'Hidden', Hidden: 1 },
    { name: 'Empty', Hidden: 0 },
  ] };
  return XLSX.write(book, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
}

test('parses visible sheets with dimensions and formatted values', () => {
  const wb = openWorkbook(sample());
  expect(wb.sheets).toEqual([
    { name: 'Data', rows: 100, cols: 27 },
    { name: 'Second', rows: 1, cols: 1 },
    { name: 'Empty', rows: 0, cols: 0 },
  ]);
  expect(wb.read(0, 0, 0, 2, 3)).toEqual([
    ['Name', 'Amount', 'When'],
    ['Alpha', '1234.5', '2024-01-31'],
  ]);
  expect(wb.read(0, 99, 26, 1, 1)).toEqual([['far away']]);
  expect(wb.read(0, 98, 25, 2, 2)).toEqual([['', ''], ['', 'far away']]);
  expect(wb.read(1, 0, 0, 1, 1)).toEqual([['only']]);
  expect(wb.read(2, 0, 0, 2, 2)).toEqual([['', ''], ['', '']]);
});

test('pads out-of-range viewport reads', () => {
  const wb = openWorkbook(sample());
  expect(wb.read(0, 99, 26, 2, 2)).toEqual([['far away', ''], ['', '']]);
  expect(wb.read(0, -5, -2, 1, 1)).toEqual([['Name']]);
});

test('does not evaluate formulas and only shows cached formatted values', () => {
  const ws = XLSX.utils.aoa_to_sheet([['', '']]);
  ws.B1 = { t: 'n', f: '1+1', v: 42 };
  ws.A1 = { t: 'n', f: '1+1' };
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, ws, 'Sheet1');
  const data = XLSX.write(book, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
  const wb = openWorkbook(data);
  expect(wb.read(0, 0, 0, 1, 2)).toEqual([['', '42']]);
});

test('rejects non-ZIP, corrupted archives, and workbooks without visible sheets', () => {
  expect(() => openWorkbook(new TextEncoder().encode('a,b\n1,2').buffer)).toThrow();
  const broken = sample().slice(0, 24);
  expect(() => openWorkbook(broken)).toThrow();

  const ws = XLSX.utils.aoa_to_sheet([['secret']]);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, ws, 'Hidden');
  book.Workbook = { Sheets: [{ name: 'Hidden', Hidden: 2 }] };
  const hiddenOnly = XLSX.write(book, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
  expect(() => openWorkbook(hiddenOnly)).toThrow(/visible/);
});
