import { rawUrl, type ReadOnlyFile } from '../api.ts';

export const officeLimit = 100 * 1024 * 1024;

export async function fetchOffice(file: ReadOnlyFile, signal: AbortSignal) {
  const response = await fetch(rawUrl(file), { signal });
  return readArchive(response, officeLimit);
}

export async function readArchive(response: Response, limit: number) {
  // The file may have changed since api/file. Proxies can also omit Content-Length.
  const length = response.headers.get('content-length');
  if (!response.ok || Number(length) > limit) {
    await response.body?.cancel();
    throw Error(response.ok ? 'Office preview limit exceeded' : `HTTP ${response.status}`);
  }
  if (response.body && (!length || response.headers.has('content-encoding'))) {
    let bytes = 0;
    const bounded = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        bytes += chunk.byteLength;
        if (bytes > limit) throw Error('Office preview limit exceeded');
        controller.enqueue(chunk);
      },
    }));
    return new Response(bounded).arrayBuffer();
  }
  const data = await response.arrayBuffer();
  if (data.byteLength > limit) throw Error('Office preview limit exceeded');
  return data;
}
