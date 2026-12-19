import { openWorkbook } from './workbook.ts';

type Book = ReturnType<typeof openWorkbook>;
export type Sheet = Book['sheets'][number];
export type Region = { sheet: number; row: number; col: number; rows: number; cols: number };
export type Reply = { sheets: Sheet[] } | { region: Region; cells: string[][] };

let book: Book;
self.onmessage = ({ data }: MessageEvent<ArrayBuffer | Region>) => {
  if (data instanceof ArrayBuffer) {
    book = openWorkbook(data);
    self.postMessage({ sheets: book.sheets });
  } else {
    const { sheet, row, col, rows, cols } = data;
    self.postMessage({ region: data, cells: book.read(sheet, row, col, rows, cols) });
  }
};
