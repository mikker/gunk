// Reading a request body under a byte cap: refused up front by Content-Length,
// and while streaming, so a body without (or lying about) Content-Length can't
// make us buffer more than the cap.

import { concatBytes } from "./data";

/** The body's bytes, or null once it passes `max` bytes. */
export async function readCappedBytes(request: Request, max: number): Promise<Uint8Array | null> {
  if (Number(request.headers.get("Content-Length") ?? 0) > max) return null;
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return concatBytes(chunks);
}

/** The body as UTF-8 text (invalid bytes replaced, as Request.text() does), or null once it passes `max` bytes. */
export async function readCappedText(request: Request, max: number): Promise<string | null> {
  const bytes = await readCappedBytes(request, max);
  return bytes && new TextDecoder().decode(bytes);
}
