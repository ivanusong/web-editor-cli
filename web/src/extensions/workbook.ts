import { read, utils, type WorkSheet } from '@e965/xlsx';

export type SheetInfo = { name: string; rows: number; cols: number };
export type Workbook = {
  sheets: SheetInfo[];
  read(sheet: number, row: number, col: number, rows: number, cols: number): string[][];
};

function isZip(data: ArrayBuffer): boolean {
  const bytes = new Uint8Array(data, 0, Math.min(data.byteLength, 4));
  return bytes.length === 4 &&
    bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

function bounds(ws: WorkSheet): { rows: number; cols: number } {
  const ref = ws['!ref'];
  if (!ref) return { rows: 0, cols: 0 };
  const range = utils.decode_range(ref);
  // Coordinates stay anchored to A1 so headers and sparse cells keep their Excel positions.
  return { rows: range.e.r + 1, cols: range.e.c + 1 };
}

function cellText(ws: WorkSheet, row: number, col: number): string {
  const cell = ws[utils.encode_cell({ r: row, c: col })];
  if (!cell) return '';
  // Never synthesize a value from a formula without a cached result.
  if (cell.f && cell.v == null) return '';
  if (cell.w != null) return String(cell.w);
  if (cell.v == null) return '';
  return String(cell.v);
}

export function openWorkbook(data: ArrayBuffer): Workbook {
  if (!(data instanceof ArrayBuffer) || !isZip(data)) {
    throw new Error('Unsupported workbook: only ZIP XLSX files are supported');
  }

  let parsed;
  try {
    parsed = read(new Uint8Array(data), {
      type: 'array',
      cellFormula: false,
      cellHTML: false,
      cellStyles: false,
      cellDates: false,
    });
  } catch (error) {
    throw new Error('Invalid or corrupted XLSX workbook', { cause: error });
  }

  const visible: { name: string; ws: WorkSheet; rows: number; cols: number }[] = [];
  parsed.SheetNames.forEach((name, index) => {
    if (parsed.Workbook?.Sheets?.[index]?.Hidden) return;
    const ws = parsed.Sheets[name];
    if (!ws) return;
    visible.push({ name, ws, ...bounds(ws) });
  });
  if (!visible.length) throw new Error('Workbook has no visible sheets');

  const sheets: SheetInfo[] = visible.map(({ name, rows, cols }) => ({ name, rows, cols }));

  return {
    sheets,
    read(sheet, row, col, rows, cols) {
      const target = visible[sheet];
      if (!target) throw new RangeError(`Invalid sheet index: ${sheet}`);
      const height = Math.max(0, Math.floor(rows));
      const width = Math.max(0, Math.floor(cols));
      const top = Math.max(0, Math.floor(row));
      const left = Math.max(0, Math.floor(col));
      const out: string[][] = [];
      for (let r = top; r < top + height; r++) {
        const line: string[] = [];
        for (let c = left; c < left + width; c++) {
          line.push(r < target.rows && c < target.cols ? cellText(target.ws, r, c) : '');
        }
        out.push(line);
      }
      return out;
    },
  };
}
