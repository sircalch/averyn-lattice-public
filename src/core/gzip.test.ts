import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { decompressGzip } from "./gzip";

describe("bounded gzip decompression", () => {
  it("decompresses valid UTF-8 data without changing its bytes", async () => {
    const input = new TextEncoder().encode("data_demo\n_atom_site.id 1\n");
    const compressed = gzipSync(input);
    const output = await decompressGzip(compressed.buffer.slice(compressed.byteOffset, compressed.byteOffset + compressed.byteLength), 1024);
    expect([...output]).toEqual([...input]);
  });

  it("rejects expansion beyond the caller's output limit", async () => {
    const compressed = gzipSync(new Uint8Array(129));
    await expect(decompressGzip(compressed.buffer.slice(compressed.byteOffset, compressed.byteOffset + compressed.byteLength), 128))
      .rejects.toThrow(/Decompressed structure exceeds the output safety limit/);
  });

  it("rejects corrupt gzip input with a safe diagnostic", async () => {
    const corrupted = Uint8Array.from([0x1f, 0x8b, 0x00, 0x00]);
    await expect(decompressGzip(corrupted.buffer, 1024)).rejects.toThrow(/Gzip decompression failed/);
  });
});
