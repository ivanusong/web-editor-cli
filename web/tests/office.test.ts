import { expect, mock, test } from 'bun:test';
import { readArchive } from '../src/extensions/office.ts';

test('Office previews cancel oversized responses before reading the replacement file', async () => {
  const cancel = mock();
  const response = new Response(new ReadableStream({ cancel }), { headers: { 'Content-Length': '9' } });
  await expect(readArchive(response, 8)).rejects.toThrow('limit');
  expect(cancel).toHaveBeenCalledTimes(1);
});

test('Office previews bound streamed and decoded data even without a reliable length', async () => {
  for (const headers of [new Headers(), new Headers({ 'content-length': '2', 'content-encoding': 'gzip' })]) {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(5));
        controller.enqueue(new Uint8Array(4));
        controller.close();
      },
    });
    await expect(readArchive(new Response(stream, { headers }), 8)).rejects.toThrow('limit');
  }
  const bytes = new Uint8Array([1, 2, 3]);
  expect(new Uint8Array(await readArchive(new Response(bytes), 3))).toEqual(bytes);
});
