import { StructureInputError } from "./structure";

/** Decompress a gzip payload incrementally, rejecting expansion above the caller's byte limit. */
export async function decompressGzip(input: ArrayBuffer, maximumOutputBytes: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new StructureInputError("This browser does not support local gzip decompression.");
  }

  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(input));
        controller.close();
      },
    });
    // The DOM lib types DecompressionStream's writable as BufferSource rather
    // than byte chunks, although runtime input here is always Uint8Array data.
    const decompressor = new DecompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>;
    const stream = source.pipeThrough(decompressor);
    reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maximumOutputBytes) {
        await reader.cancel();
        throw new StructureInputError("Decompressed structure exceeds the output safety limit.");
      }
      chunks.push(value);
    }
    const output = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      output.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return output;
  } catch (error) {
    if (error instanceof StructureInputError) throw error;
    throw new StructureInputError("Gzip decompression failed; the compressed structure may be corrupted.");
  } finally {
    reader?.releaseLock();
  }
}
