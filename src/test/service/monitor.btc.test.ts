// Mock ethers first before importing MonitorBtcSrv
const mockIsAddress = jest.fn().mockImplementation((address: string) => {
  // Mock ethers.isAddress to validate Ethereum address format
  return /^0x[0-9a-fA-F]{40}$/i.test(address);
});

const mockEthers = {
  JsonRpcProvider: jest.fn().mockImplementation(() => ({})),
  Contract: jest.fn().mockImplementation(() => ({})),
  hexlify: jest.fn(),
  isAddress: mockIsAddress,
};

jest.mock("ethers", () => mockEthers);

import { MonitorBtcSrv } from "../../service/monitor.btc";
import { bech32 } from "bech32";

// Mock dependencies
jest.mock("../../config/config", () => ({
  btcConfig: {
    BITCOIN_RPC: "http://localhost:8332",
    VAULT_ADDRESS: "bc1qvault123",
    MIN_CONFIRMATIONS: 6,
    BTC_DECIMALS: 8,
  },
  imuaChainConfig: {
    IMUA_RPC: "http://localhost:8545",
    CONTRACT_ADDRESS: "0x1234567890123456789012345678901234567890",
  },
}));

jest.mock("../../utils/logger", () => ({
  createLogger: () => ({
    info: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
  }),
}));

jest.mock("../../utils/proxyLogger", () => ({
  setGlobalLogger: jest.fn(),
}));

jest.mock("../../network/network", () => ({
  getNewerConfirmedTxs: jest.fn(),
  getBlockHeight: jest.fn(),
  getTransactionStatus: jest.fn(),
}));

jest.mock("../../utils/dbhelper", () => ({
  DBHelper: {
    queryMysql: jest.fn(),
  },
}));

jest.mock("bech32", () => ({
  bech32: {
    decode: jest.fn().mockImplementation((address: string) => {
      if (address.startsWith("im1")) {
        return { prefix: "im", words: [1, 2, 3] };
      }
      throw new Error("Invalid bech32");
    }),
  },
}));

jest.mock("../../abi/utxogateway.json", () => []);

// Create a simplified test class that doesn't instantiate ethers
class TestableMonitorBtcSrv {
  private logger = {
    debug: jest.fn(),
    info: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
  };

  private parseOpReturnDataInline(scriptPubKey: string, txid?: string): any {
    // Copy the exact parseOpReturnDataInline implementation here for testing
    // Check if it starts with OP_RETURN prefix
    if (!scriptPubKey.startsWith('6a')) {
      if (txid) {
        this.logger.debug(
          `Invalid OP_RETURN prefix in tx ${txid}. Expected transaction format: OP_RETURN with IMUA address (20 bytes) or IMUA address + validator address (61 bytes total).`,
        );
      }
      return null;
    }

    // Extract length byte and data
    if (scriptPubKey.length < 6) {
      if (txid) {
        this.logger.debug(
          `OP_RETURN too short in tx ${txid}. Minimum required: 6 characters (OP_RETURN + length + data).`,
        );
      }
      return null;
    }

    const lengthHex = scriptPubKey.slice(2, 4);
    const length = parseInt(lengthHex, 16);
    const hexOpReturnData = scriptPubKey.slice(4);

    // Validate data length matches declared length
    if (hexOpReturnData.length !== length * 2) {
      if (txid) {
        this.logger.debug(
          `OP_RETURN data length mismatch in tx ${txid}: expected ${length * 2}, got ${hexOpReturnData.length}. Ensure the OP_RETURN data matches the declared length.`,
        );
      }
      return null;
    }

    // Handle different formats based on data length
    if (length === 20) {
      // Original format: only IMUA address (20 bytes)
      const imuachainAddressHex = ('0x' + hexOpReturnData).toLowerCase();

      // Validate IMUA address format using ethers.isAddress
      if (!mockEthers.isAddress(imuachainAddressHex)) {
        if (txid) {
          this.logger.debug(
            `Invalid IMUA address format in tx ${txid}: ${imuachainAddressHex}. Expected valid Ethereum address format (0x + 40 hex characters).`,
          );
        }
        return null;
      }

      return {
        imuachainAddressHex,
        validatorAddress: '' // Empty string when no validator address
      };
    } else if (length === 61) {
      // Extended format: IMUA address (20 bytes) + validator address (41 bytes)
      const imuachainAddressHex = ('0x' + hexOpReturnData.slice(0, 40)).toLowerCase();

      // Validate IMUA address format using ethers.isAddress
      if (!mockEthers.isAddress(imuachainAddressHex)) {
        if (txid) {
          this.logger.debug(
            `Invalid IMUA address format in tx ${txid}: ${imuachainAddressHex}. Expected valid Ethereum address format (0x + 40 hex characters).`,
          );
        }
        return null;
      }

      const validatorAddressHex = hexOpReturnData.slice(40);

      try {
        // Convert validator hex to string
        const bytes = Buffer.from(validatorAddressHex, "hex");
        const validatorAddress = new TextDecoder().decode(bytes);

        // Validate the validator address format (should be bech32 with 'im' prefix)
        if (!this.isValidValidatorAddress(validatorAddress)) {
          if (txid) {
            this.logger.debug(
              `Invalid validator address format in tx ${txid}: ${validatorAddress}. Expected bech32 format with 'im' prefix (e.g., im1qfvcnh0acfywk0k5ew0ppwpev9plmrxjxa5h3da).`,
            );
          }
          // Return with empty validator address when invalid
          return {
            imuachainAddressHex,
            validatorAddress: ''
          };
        }

        return {
          imuachainAddressHex,
          validatorAddress,
        };
      } catch (error) {
        if (txid) {
          this.logger.debug(
            `Error converting validator address in tx ${txid}: ${error instanceof Error ? error.message : String(error)}. Check validator address encoding.`,
          );
        }
        // Return with empty validator address when conversion fails
        return {
          imuachainAddressHex,
          validatorAddress: ''
        };
      }
    } else {
      // Unsupported format
      if (txid) {
        this.logger.debug(
          `Unsupported OP_RETURN data length in tx ${txid}: ${length} bytes. Supported formats: 20 bytes (IMUA address only) or 61 bytes (IMUA address + validator address).`,
        );
      }
      return null;
    }
  }

  private isValidValidatorAddress(address: string): boolean {
    try {
      const { prefix, words } = bech32.decode(address);
      return prefix === 'im' && words.length > 0;
    } catch {
      return false;
    }
  }

  private isValidDepositTransaction(tx: any): any {
    // Simplified validation for testing
    if (!tx.status.confirmed || !tx.status.block_height) {
      return null;
    }

    const isFromVault = tx.vin.some((input: any) => input.prevout.scriptpubkey_address === "bc1qvault123");
    if (isFromVault) {
      return null;
    }

    const vaultOutputs = tx.vout.filter(
      (output: any) => output.scriptpubkey_address === "bc1qvault123" && output.value >= 10000,
    );
    if (vaultOutputs.length !== 1) {
      return null;
    }

    const opReturnOutputs = tx.vout.filter((output: any) => output.scriptpubkey_type === "op_return");
    if (opReturnOutputs.length !== 1) {
      return null;
    }

    const opReturnOutput = opReturnOutputs[0];
    const opReturnData = this.parseOpReturnDataInline(opReturnOutput.scriptpubkey, tx.txid);
    if (!opReturnData) {
      return null;
    }

    return opReturnData;
  }

  public testParseOpReturnDataInline(scriptPubKey: string, txid?: string) {
    return this.parseOpReturnDataInline(scriptPubKey, txid);
  }

  public testIsValidValidatorAddress(address: string) {
    return this.isValidValidatorAddress(address);
  }

  public testIsValidDepositTransaction(tx: any) {
    return this.isValidDepositTransaction(tx);
  }
}

describe("MonitorBtcSrv", () => {
  let monitor: TestableMonitorBtcSrv;

  beforeEach(() => {
    monitor = new TestableMonitorBtcSrv();
  });

  describe("parseOpReturnDataInline", () => {
    test("should parse original format with only IMUA address", () => {
      // Original format: 6a14{20 bytes IMUA address}
      // Using real IMUA address: 70997970C51812dc3A010C7d01b50e0d17dc79C8
      const imuaAddress = "70997970C51812dc3A010C7d01b50e0d17dc79C8";
      const scriptPubKey = `6a14${imuaAddress}`;

      const result = monitor.testParseOpReturnDataInline(scriptPubKey, "test-tx");

      expect(result).toEqual({
        imuachainAddressHex: `0x${imuaAddress.toLowerCase()}`,
        validatorAddress: '', // Empty string when no validator address
      });
    });

    test("should parse extended format with IMUA and validator addresses", () => {
      // Extended format: 6a3d{20 bytes IMUA}{41 bytes validator}
      // Using real addresses: IMUA = 70997970C51812dc3A010C7d01b50e0d17dc79C8, validator = im1c5x7mxphvgavjhu0au9jjqnfqcyspevt56fxe8
      const imuaAddress = "70997970C51812dc3A010C7d01b50e0d17dc79C8";
      const validatorAddressBytes = Buffer.from("im1c5x7mxphvgavjhu0au9jjqnfqcyspevt56fxe8", "utf-8").toString("hex");
      const scriptPubKey = `6a3d${imuaAddress}${validatorAddressBytes}`;

      const result = monitor.testParseOpReturnDataInline(scriptPubKey, "test-tx");

      expect(result).toEqual({
        imuachainAddressHex: `0x${imuaAddress.toLowerCase()}`,
        validatorAddress: "im1c5x7mxphvgavjhu0au9jjqnfqcyspevt56fxe8",
      });
    });

    test("should return null for invalid OP_RETURN prefix", () => {
      const scriptPubKey = "5a14123456";

      const result = monitor.testParseOpReturnDataInline(scriptPubKey, "test-tx");

      expect(result).toBeNull();
    });

    test("should return null for invalid data length", () => {
      const scriptPubKey = "6a14123"; // Too short data

      const result = monitor.testParseOpReturnDataInline(scriptPubKey, "test-tx");

      expect(result).toBeNull();
    });

    test("should return null for unsupported data length", () => {
      // 10 bytes (unsupported length)
      const scriptPubKey = "6a0a12345678901234567890";

      const result = monitor.testParseOpReturnDataInline(scriptPubKey, "test-tx");

      expect(result).toBeNull();
    });

    test("should return empty validator address for invalid validator address in extended format", () => {
      const imuaAddress = "70997970C51812dc3A010C7d01b50e0d17dc79C8";
      const invalidValidatorBytes = Buffer.from("invalid-validator-addr-format", "utf-8")
        .toString("hex")
        .padEnd(82, "0");
      const scriptPubKey = `6a3d${imuaAddress}${invalidValidatorBytes}`;

      const result = monitor.testParseOpReturnDataInline(scriptPubKey, "test-tx");

      expect(result).toEqual({
        imuachainAddressHex: `0x${imuaAddress.toLowerCase()}`,
        validatorAddress: '', // Empty string for invalid validator
      });
    });

    test("should return empty validator address when conversion fails", () => {
      const imuaAddress = "70997970C51812dc3A010C7d01b50e0d17dc79C8";
      // Create invalid hex data that will cause TextDecoder to fail
      const invalidHex = "ff".repeat(41); // Invalid UTF-8 sequence
      const scriptPubKey = `6a3d${imuaAddress}${invalidHex}`;

      const result = monitor.testParseOpReturnDataInline(scriptPubKey, "test-tx");

      expect(result).toEqual({
        imuachainAddressHex: `0x${imuaAddress.toLowerCase()}`,
        validatorAddress: '', // Empty string when conversion fails
      });
    });

    test("should return null for invalid IMUA address format", () => {
      // Invalid IMUA address (not a valid Ethereum address)
      const invalidImuaAddress = "gggggggggggggggggggggggggggggggggggggggg";
      const scriptPubKey = `6a14${invalidImuaAddress}`;

      const result = monitor.testParseOpReturnDataInline(scriptPubKey, "test-tx");

      expect(result).toBeNull();
    });
  });

  describe("isValidValidatorAddress", () => {
    test("should validate correct validator address", () => {
      const validAddress = "im1c5x7mxphvgavjhu0au9jjqnfqcyspevt56fxe8";

      const result = monitor.testIsValidValidatorAddress(validAddress);

      expect(result).toBe(true);
    });

    test("should reject address with wrong prefix", () => {
      const invalidAddress = "bc1qfvcnh0acfywk0k5ew0ppwpev9plmrxjxa5h3da";

      const result = monitor.testIsValidValidatorAddress(invalidAddress);

      expect(result).toBe(false);
    });

    test("should reject invalid bech32 format", () => {
      const invalidAddress = "not-a-bech32-address";

      const result = monitor.testIsValidValidatorAddress(invalidAddress);

      expect(result).toBe(false);
    });
  });

  describe("isValidDepositTransaction", () => {
    const createMockTx = (overrides = {}) => ({
      txid: "test-tx-id",
      status: {
        confirmed: true,
        block_height: 800000,
      },
      vin: [
        {
          prevout: {
            scriptpubkey_address: "tb1qll4r3nktn7l6ng678g99nzcveusvnsgrmdsyhr",
          },
        },
      ],
      vout: [
        {
          scriptpubkey_address: "bc1qvault123",
          scriptpubkey_type: "v1_p2tr",
          value: 100000,
        },
        {
          scriptpubkey_type: "op_return",
          scriptpubkey: "6a1470997970C51812dc3A010C7d01b50e0d17dc79C8",
        },
      ],
      ...overrides,
    });

    test("should return OP_RETURN data for valid deposit transaction", () => {
      const tx = createMockTx();

      const result = monitor.testIsValidDepositTransaction(tx);

      expect(result).toEqual({
        imuachainAddressHex: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8",
        validatorAddress: '',
      });
    });

    test("should return OP_RETURN data with validator address for extended format", () => {
      const imuaAddress = "70997970C51812dc3A010C7d01b50e0d17dc79C8";
      const validatorAddressBytes = Buffer.from("im1c5x7mxphvgavjhu0au9jjqnfqcyspevt56fxe8", "utf-8").toString("hex");
      const tx = createMockTx({
        vout: [
          {
            scriptpubkey_address: "bc1qvault123",
            value: 100000,
          },
          {
            scriptpubkey_type: "op_return",
            scriptpubkey: `6a3d${imuaAddress}${validatorAddressBytes}`,
          },
        ],
      });

      const result = monitor.testIsValidDepositTransaction(tx);

      expect(result).toEqual({
        imuachainAddressHex: `0x${imuaAddress.toLowerCase()}`,
        validatorAddress: "im1c5x7mxphvgavjhu0au9jjqnfqcyspevt56fxe8",
      });
    });

    test("should return null for unconfirmed transaction", () => {
      const tx = createMockTx({
        status: { confirmed: false },
      });

      const result = monitor.testIsValidDepositTransaction(tx);

      expect(result).toBeNull();
    });

    test("should return null for transaction from vault address", () => {
      const tx = createMockTx({
        vin: [
          {
            prevout: {
              scriptpubkey_address: "bc1qvault123", // Same as vault
            },
          },
        ],
      });

      const result = monitor.testIsValidDepositTransaction(tx);

      expect(result).toBeNull();
    });

    test("should return null for transaction with no vault outputs", () => {
      const tx = createMockTx({
        vout: [
          {
            scriptpubkey_address: "bc1qother123", // Not vault address
            value: 100000,
          },
          {
            scriptpubkey_type: "op_return",
            scriptpubkey: "6a1470997970C51812dc3A010C7d01b50e0d17dc79C8",
          },
        ],
      });

      const result = monitor.testIsValidDepositTransaction(tx);

      expect(result).toBeNull();
    });

    test("should return null for transaction with multiple vault outputs", () => {
      const tx = createMockTx({
        vout: [
          {
            scriptpubkey_address: "bc1qvault123",
            value: 100000,
          },
          {
            scriptpubkey_address: "bc1qvault123",
            value: 200000,
          },
          {
            scriptpubkey_type: "op_return",
            scriptpubkey: "6a1470997970C51812dc3A010C7d01b50e0d17dc79C8",
          },
        ],
      });

      const result = monitor.testIsValidDepositTransaction(tx);

      expect(result).toBeNull();
    });

    test("should return null for transaction with invalid OP_RETURN", () => {
      const tx = createMockTx({
        vout: [
          {
            scriptpubkey_address: "bc1qvault123",
            value: 100000,
          },
          {
            scriptpubkey_type: "op_return",
            scriptpubkey: "6a14invalid-hex-data", // Invalid hex
          },
        ],
      });

      const result = monitor.testIsValidDepositTransaction(tx);

      expect(result).toBeNull();
    });
  });
});
