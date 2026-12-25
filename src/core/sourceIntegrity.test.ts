import { describe, expect, it } from "vitest";
import { base64ToBytes, bytesToBase64 } from "./sourceIntegrity";

describe("original source byte retention", () => {
  it("round-trips UTF-8 bytes including BOM and CRLF without decoding them first", () => {
    const original = new Uint8Array([0xef, 0xbb, 0xbf, 0x61, 0x0d, 0x0a, 0xc3, 0xa9]);
    const encoded = bytesToBase64(original);
    expect([...base64ToBytes(encoded)]).toEqual([...original]);
    expect(new TextDecoder("utf-8", { fatal: true }).decode(base64ToBytes(encoded))).toBe("a\r\né");
  });

  it("rejects malformed base64 instead of fabricating source bytes", () => {
    expect(() => base64ToBytes("not base64!")).toThrow(/base64/i);
  });
});
