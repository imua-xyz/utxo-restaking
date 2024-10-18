// utf8Utils.test.ts
import { add } from "winston";

jest.setTimeout(60 * 1000);
import {
  stringToUtf8Bytes,
  utf8BytesToString,
  utf8BytesToHex,
  hexToUtf8Bytes,
  hexToAddress,
} from "../../utils/utf8Utils";

describe("UTF-8 Utility Functions", () => {
  afterAll(() => {
    setTimeout(() => process.exit(1), 6000);
  });
  test("should correctly convert between string, UTF-8 bytes, and hex", () => {
    const testStrings = [
      "102f5578c65f78cda5b1c4b35b58281b66c27a4929bb4f938fd15fa8f2d1c58b-1",
      "tb1p43yswl96qlz9v9m6wtvv9c7s0jv7g6dktwfcuzle6nflyyhrqhpqtdacpy",
      "tb1pdwf5ar0kxr2sdhxw28wqhjwzynzlkdrqlgx8ju3sr02hkldqmlfspm0mmh",
      "tb1q720f5uhfsa37c79745mkme3wh3yt5xtw5me96w",
    ];

    testStrings.forEach((originalString) => {
      // Test string to UTF-8 bytes
      const utf8Bytes = stringToUtf8Bytes(originalString);
      expect(utf8Bytes).toBeInstanceOf(Uint8Array);

      // Test UTF-8 bytes to string
      const restoredString = utf8BytesToString(utf8Bytes);
      expect(restoredString).toBe(originalString);

      // Test UTF-8 bytes to hex
      const hexString = utf8BytesToHex(utf8Bytes);
      expect(hexString).toMatch(/^0x[0-9a-f]+$/i);

      // Test hex to UTF-8 bytes
      const bytesFromHex = hexToUtf8Bytes(hexString);
      expect(bytesFromHex).toBeInstanceOf(Uint8Array);
      expect(bytesFromHex).toEqual(utf8Bytes);

      // Test hex directly to string
      const stringFromHex = utf8BytesToString(hexString);
      expect(stringFromHex).toBe(originalString);
    });
  });

  test("should handle empty string", () => {
    const emptyString = "";
    const emptyBytes = stringToUtf8Bytes(emptyString);
    expect(emptyBytes.length).toBe(0);
    expect(utf8BytesToString(emptyBytes)).toBe(emptyString);
    expect(utf8BytesToHex(emptyBytes)).toBe("0x");
  });

  test("address bytesLike", () => {
    const addressBytes = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8000000000000000000000000";
    const addr = addressBytes.slice(0, 42);
    expect(hexToAddress(addr)).toBe("0x70997970C51812dc3A010C7d01b50e0d17dc79C8");
  });

  test("should throw error for invalid hex string", () => {
    const invalidHex = "0xInvalidHex";
    expect(() => hexToUtf8Bytes(invalidHex)).toThrow();
  });
});
