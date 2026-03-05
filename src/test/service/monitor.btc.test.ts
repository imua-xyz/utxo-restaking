jest.mock("../../utils/logger", () => ({
  createLogger: jest.fn().mockReturnValue({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  }),
}));
jest.mock("../../utils/proxyLogger", () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  setGlobalLogger: jest.fn(),
}));
jest.mock("../../network/network");
jest.mock("../../utils/dbhelper");
jest.mock("ethers", () => {
  const actual = jest.requireActual("ethers");
  return {
    ...actual,
    ethers: {
      ...actual.ethers,
      JsonRpcProvider: jest.fn(),
      Contract: jest.fn().mockImplementation(() => ({})),
      isAddress: actual.ethers.isAddress,
      hexlify: actual.ethers.hexlify,
    },
  };
});

import { MonitorBtcSrv } from "../../service/monitor.btc";

type ParseFn = (scriptPubKey: string, txid?: string) => { imuachainAddressHex: string; validatorAddress: string } | null;

describe("parseOpReturnDataInline", () => {
  let monitor: InstanceType<typeof MonitorBtcSrv>;
  let parse: ParseFn;

  beforeAll(() => {
    monitor = new MonitorBtcSrv(60, 5000, 5000);
    parse = (monitor as unknown as Record<string, ParseFn>)["parseOpReturnDataInline"].bind(monitor);
  });

  afterAll(() => {
    // Only deactivate timers — avoid stop() which calls process.exit.
    (monitor as unknown as Record<string, boolean>)["isMonitoringActive"] = false;
    const timer = (monitor as unknown as Record<string, NodeJS.Timeout | null>)["timer"];
    if (timer) {
      clearTimeout(timer);
      (monitor as unknown as Record<string, null>)["timer"] = null;
    }
  });

  function buildScript(dataHex: string): string {
    const byteLength = dataHex.length / 2;
    const lengthHex = byteLength.toString(16).padStart(2, "0");
    return `6a${lengthHex}${dataHex}`;
  }

  const validImua20Hex = "70997970c51812dc3a010c7d01b50e0d17dc79c8";

  // Valid bech32 address: im1qypqxpq9qcrsszgszyfpx9q4zct3sxfqu4ke7g (41 bytes, valid checksum)
  const validValidatorAscii = "im1qypqxpq9qcrsszgszyfpx9q4zct3sxfqu4ke7g";
  const validValidatorHex = Buffer.from(validValidatorAscii).toString("hex");

  describe("20-byte format (IMUA address only)", () => {
    it("should parse valid 20-byte OP_RETURN", () => {
      const script = buildScript(validImua20Hex);
      const result = parse(script, "test-tx");

      expect(result).toEqual({
        imuachainAddressHex: `0x${validImua20Hex}`,
        validatorAddress: "",
      });
    });

    it("should accept zero address in 20-byte format", () => {
      const script = buildScript("00".repeat(20));
      const result = parse(script, "test-tx");

      expect(result).toEqual({
        imuachainAddressHex: "0x" + "00".repeat(20),
        validatorAddress: "",
      });
    });
  });

  describe("61-byte format (IMUA + validator address)", () => {
    it("should parse valid 61-byte OP_RETURN with validator", () => {
      const dataHex = validImua20Hex + validValidatorHex;
      const script = buildScript(dataHex);
      const result = parse(script, "test-tx");

      expect(result).toEqual({
        imuachainAddressHex: `0x${validImua20Hex}`,
        validatorAddress: validValidatorAscii,
      });
    });

    it("should return empty validator for non-printable bytes", () => {
      const badValidatorHex = "00".repeat(41);
      const dataHex = validImua20Hex + badValidatorHex;
      const script = buildScript(dataHex);
      const result = parse(script, "test-tx");

      expect(result).toEqual({
        imuachainAddressHex: `0x${validImua20Hex}`,
        validatorAddress: "",
      });
    });

    it("should return empty validator for non-alphanumeric characters", () => {
      const badValidator = "im1_special!chars@here#aaaaaaaaaaaaaaaaaa";
      expect(Buffer.from(badValidator).length).toBe(41);
      const badValidatorHex = Buffer.from(badValidator).toString("hex");
      const dataHex = validImua20Hex + badValidatorHex;
      const script = buildScript(dataHex);
      const result = parse(script, "test-tx");

      expect(result).toEqual({
        imuachainAddressHex: `0x${validImua20Hex}`,
        validatorAddress: "",
      });
    });

    it("should return empty validator for wrong bech32 prefix", () => {
      const { bech32 } = require("bech32");
      const words = bech32.toWords(Buffer.alloc(20, 0x02));
      let addr: string = bech32.encode("bc", words);
      while (Buffer.from(addr).length < 41) addr += "q";
      addr = addr.slice(0, 41);
      const wrongPrefixHex = Buffer.from(addr).toString("hex");
      const dataHex = validImua20Hex + wrongPrefixHex;
      const script = buildScript(dataHex);
      const result = parse(script, "test-tx");

      expect(result).toEqual({
        imuachainAddressHex: `0x${validImua20Hex}`,
        validatorAddress: "",
      });
    });
  });

  describe("invalid formats", () => {
    it("should reject script not starting with 6a (OP_RETURN)", () => {
      const script = "76a914" + validImua20Hex;
      const result = parse(script, "test-tx");
      expect(result).toBeNull();
    });

    it("should reject script too short", () => {
      const result = parse("6a", "test-tx");
      expect(result).toBeNull();
    });

    it("should reject length mismatch", () => {
      const script = "6a14" + "aa".repeat(10);
      const result = parse(script, "test-tx");
      expect(result).toBeNull();
    });

    it("should reject unsupported data length (not 20 or 61)", () => {
      const script = buildScript("aa".repeat(30));
      const result = parse(script, "test-tx");
      expect(result).toBeNull();
    });

    it("should work without txid parameter", () => {
      const script = "6a14" + "aa".repeat(10);
      const result = parse(script);
      expect(result).toBeNull();
    });
  });
});
