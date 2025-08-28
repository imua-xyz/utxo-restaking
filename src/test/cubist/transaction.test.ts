import { BitcoinTransactionBuilder, TransactionParams } from "../../cubist/transaction";
import { MfaManager } from "../../cubist/mfaManager";
import * as bc from "bitcoinjs-lib";
import * as cs from "@cubist-labs/cubesigner-sdk";

// Mock external dependencies
jest.mock("../../cubist/mfaManager", () => ({
  MfaManager: jest.fn().mockImplementation(() => ({
    findActiveMfaAttempt: jest.fn(),
    updateMfaStatus: jest.fn(),
    waitForMfaApproval: jest.fn(),
    completeSignatureWithReceipt: jest.fn(),
  })),
}));
jest.mock("../../cubist/csClient");
jest.mock("../../utils/sigutil");
jest.mock("../../network/network");
jest.mock("../../config/config");

describe("BitcoinTransactionBuilder", () => {
  let builder: BitcoinTransactionBuilder;
  let mockSigningKey: any;
  let mockPsbt: any;
  let mockMfaManagerInstance: any;

  beforeEach(() => {
    // Clear all mocks
    jest.clearAllMocks();

    // Mock bitcoinjs-lib PSBT
    jest.spyOn(bc.Psbt, "fromHex").mockImplementation(() => mockPsbt);

    // Create mock PSBT
    mockPsbt = {
      toHex: jest.fn().mockReturnValue("mock-psbt-hex"),
      finalizeAllInputs: jest.fn(),
      extractTransaction: jest.fn().mockReturnValue({
        toHex: jest.fn().mockReturnValue("signed-tx-hex"),
      }),
    };

    // Create mock signing key
    mockSigningKey = {
      signPsbt: jest.fn().mockResolvedValue({
        data: jest.fn().mockReturnValue({
          psbt: "signed-psbt-hex",
        }),
      }),
    };

    // Create mock MFA manager instance
    mockMfaManagerInstance = {
      findActiveMfaAttempt: jest.fn(),
      updateMfaStatus: jest.fn(),
      waitForMfaApproval: jest.fn(),
      completeSignatureWithReceipt: jest.fn(),
      signPsbtWithMfa: jest.fn(),
    };

    // Mock csClient.createCubeSignerClient
    const csClientModule = require("../../cubist/csClient");
    csClientModule.createCubeSignerClient = jest.fn().mockResolvedValue({
      sessionKeys: jest.fn().mockResolvedValue([{ materialId: "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh" }]),
      apiClient: {
        mfaGet: jest.fn(),
        mfaList: jest.fn(),
      },
      org: jest.fn().mockReturnValue({ id: "test-org-id" }),
    });

    // Mock network functions
    const networkModule = require("../../network/network");
    networkModule.getUtxos = jest.fn().mockResolvedValue([
      {
        txid: "utxo-txid-1",
        vout: 0,
        value: 100000,
        scriptpubkey: "0014" + "00".repeat(20),
        status: {
          confirmed: true,
          block_height: 100,
          block_hash: "block-hash",
          block_time: Date.now(),
        },
        vin: [
          {
            prevout: {
              scriptpubkey_address: "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh",
            },
          },
        ],
        outputs: [
          {
            scriptpubkey_address: "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh",
            value: 100000,
          },
        ],
      },
    ]);

    networkModule.getTransactionDetails = jest.fn().mockResolvedValue({
      vin: [
        {
          prevout: {
            scriptpubkey_address: "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh", // vault address
          },
        },
      ],
      vout: [
        {
          scriptpubkey_address: "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq", // user address
          value: 100000,
        },
      ],
    });
    networkModule.getFeeRate = jest.fn().mockResolvedValue(10);
    networkModule.postTransaction = jest.fn().mockResolvedValue("test-txid");

    // Mock sigutil functions
    const sigutilModule = require("../../utils/sigutil");
    sigutilModule.estimateFee = jest.fn().mockResolvedValue(1000);
    sigutilModule.addInputBasedOnAddressType = jest.fn().mockResolvedValue(undefined);

    // Mock initializeCubeSignerWithMfa function
    const transactionModule = require("../../cubist/transaction");
    transactionModule.initializeCubeSignerWithMfa = jest.fn().mockResolvedValue({
      signingKey: mockSigningKey,
      mfaManager: mockMfaManagerInstance,
      client: {},
    });

    // Create builder instance
    builder = new BitcoinTransactionBuilder(bc.networks.bitcoin, "http://localhost:8332");
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe("resumeMfaFlow", () => {
    it("should successfully resume and complete MFA flow", async () => {
      const activeMfa = {
        id: 1,
        nonce: 123n,
        mfa_id: "test-mfa-id",
        psbtHex:
          "70736274ff0100a4020000000111111111111111111111111111111111111111111111111111111111111111110000000000ffffffff0111111111111111111111111111111111111111111111111111111111111111110000000000ffffffff00",
        expires_at: new Date(Date.now() + 3600000), // 1 hour from now
        created_at: new Date(),
        updated_at: new Date(),
        status: "pending" as any,
      };

      const params: TransactionParams = {
        fromAddress: "test-from-address",
        toAddress: "test-to-address",
        amount: 100000,
        actualAmount: 100000,
        dustThreshold: 1000,
        nonce: 123n,
      };

      // Mock dependencies
      mockMfaManagerInstance.waitForMfaApproval.mockResolvedValue({
        confirmation: "test-confirmation",
      });
      mockMfaManagerInstance.completeSignatureWithReceipt.mockResolvedValue("signed-tx-hex");

      // Mock postTransaction
      const { postTransaction } = require("../../network/network");
      postTransaction.mockResolvedValue("test-txid");

      // Execute
      const result = await (builder as any).resumeMfaFlow(activeMfa, mockMfaManagerInstance, mockSigningKey, params);

      // Verify
      expect(result).toBe("test-txid");
      expect(mockMfaManagerInstance.waitForMfaApproval).toHaveBeenCalledWith("test-mfa-id");
      expect(mockMfaManagerInstance.completeSignatureWithReceipt).toHaveBeenCalledWith(
        expect.any(Object), // PSBT object
        mockSigningKey,
        "test-mfa-id",
        { confirmation: "test-confirmation" },
      );
      expect(mockMfaManagerInstance.updateMfaStatus).toHaveBeenCalledWith("test-mfa-id", "broadcast_success");
    });

    it("should handle MFA expiration", async () => {
      const activeMfa = {
        id: 2,
        nonce: 123n,
        mfa_id: "expired-mfa-id",
        psbtHex:
          "70736274ff0100a4020000000111111111111111111111111111111111111111111111111111111111111111110000000000ffffffff0111111111111111111111111111111111111111111111111111111111111111110000000000ffffffff00",
        expires_at: new Date(Date.now() - 3600000), // 1 hour ago (expired)
        created_at: new Date(),
        updated_at: new Date(),
        status: "pending" as any,
      };

      const params: TransactionParams = {
        fromAddress: "test-from-address",
        toAddress: "test-to-address",
        amount: 100000,
        actualAmount: 100000,
        dustThreshold: 1000,
        nonce: 123n,
      };

      // Execute and expect error
      await expect(
        (builder as any).resumeMfaFlow(activeMfa, mockMfaManagerInstance, mockSigningKey, params),
      ).rejects.toThrow("MFA expired-mfa-id has expired, will retry on next nonce polling");

      // Verify status update
      expect(mockMfaManagerInstance.updateMfaStatus).toHaveBeenCalledWith("expired-mfa-id", "expired");
    });

    it("should handle missing PSBT hex", async () => {
      const activeMfa = {
        id: 3,
        nonce: 123n,
        mfa_id: "test-mfa-id",
        psbtHex: null, // Missing PSBT
        expires_at: new Date(Date.now() + 3600000),
        created_at: new Date(),
        updated_at: new Date(),
        status: "pending" as any,
      };

      const params: TransactionParams = {
        fromAddress: "test-from-address",
        toAddress: "test-to-address",
        amount: 100000,
        actualAmount: 100000,
        dustThreshold: 1000,
        nonce: 123n,
      };

      // Execute and expect error
      await expect(
        (builder as any).resumeMfaFlow(activeMfa, mockMfaManagerInstance, mockSigningKey, params),
      ).rejects.toThrow("No stored PSBT for MFA test-mfa-id");
    });

    it("should handle MFA preparation failure", async () => {
      const activeMfa = {
        id: 4,
        nonce: 123n,
        mfa_id: "test-mfa-id",
        psbtHex:
          "70736274ff0100a4020000000111111111111111111111111111111111111111111111111111111111111111110000000000ffffffff0111111111111111111111111111111111111111111111111111111111111111110000000000ffffffff00",
        expires_at: new Date(Date.now() + 3600000),
        created_at: new Date(),
        updated_at: new Date(),
        status: "pending" as any,
      };

      const params: TransactionParams = {
        fromAddress: "test-from-address",
        toAddress: "test-to-address",
        amount: 100000,
        actualAmount: 100000,
        dustThreshold: 1000,
        nonce: 123n,
      };

      // Mock MFA approval failure
      const approvalError = new Error("MFA approval failed");
      mockMfaManagerInstance.waitForMfaApproval.mockRejectedValue(approvalError);

      // Execute and expect error
      await expect(
        (builder as any).resumeMfaFlow(activeMfa, mockMfaManagerInstance, mockSigningKey, params),
      ).rejects.toThrow("MFA approval failed");

      // Verify no status update for broadcast_failed (should not reach broadcast phase)
      expect(mockMfaManagerInstance.updateMfaStatus).not.toHaveBeenCalledWith("test-mfa-id", "broadcast_failed");
    });

    it("should handle broadcast failure and mark as broadcast_failed", async () => {
      const activeMfa = {
        id: 4,
        nonce: 123n,
        mfa_id: "test-mfa-id",
        psbtHex:
          "70736274ff0100a4020000000111111111111111111111111111111111111111111111111111111111111111110000000000ffffffff0111111111111111111111111111111111111111111111111111111111111111110000000000ffffffff00",
        expires_at: new Date(Date.now() + 3600000),
        created_at: new Date(),
        updated_at: new Date(),
        status: "pending" as any,
      };

      const params: TransactionParams = {
        fromAddress: "test-from-address",
        toAddress: "test-to-address",
        amount: 100000,
        actualAmount: 100000,
        dustThreshold: 1000,
        nonce: 123n,
      };

      // Mock successful MFA preparation
      mockMfaManagerInstance.waitForMfaApproval.mockResolvedValue({
        confirmation: "test-confirmation",
      });
      mockMfaManagerInstance.completeSignatureWithReceipt.mockResolvedValue("signed-tx-hex");

      // Mock broadcast failure
      const { postTransaction } = require("../../network/network");
      const broadcastError = new Error("Broadcast failed");
      postTransaction.mockRejectedValue(broadcastError);

      // Execute and expect error
      await expect(
        (builder as any).resumeMfaFlow(activeMfa, mockMfaManagerInstance, mockSigningKey, params),
      ).rejects.toThrow("Broadcast failed");

      // Verify broadcast_failed status update
      expect(mockMfaManagerInstance.updateMfaStatus).toHaveBeenCalledWith("test-mfa-id", "broadcast_failed");
    });
  });

  describe("buildTransaction", () => {
    it("should handle new transaction when no active MFA", async () => {
      const params: TransactionParams = {
        fromAddress: "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh",
        toAddress: "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq",
        amount: 100000,
        actualAmount: 100000,
        dustThreshold: 1000,
        nonce: 123n,
      };

      // Create a specific mock MFA manager for this test
      const testMfaManager = {
        findActiveMfaAttempt: jest.fn().mockResolvedValue(null),
        updateMfaStatus: jest.fn(),
        waitForMfaApproval: jest.fn(),
        completeSignatureWithReceipt: jest.fn(),
        signPsbtWithMfa: jest.fn().mockResolvedValue("signed-tx-hex"),
      };

      // Override the mock for this test
      const transactionModule = require("../../cubist/transaction");
      transactionModule.initializeCubeSignerWithMfa.mockResolvedValueOnce({
        signingKey: mockSigningKey,
        mfaManager: testMfaManager,
        client: {},
      });

      // Mock successful new transaction
      const buildNewTransactionSpy = jest.spyOn(builder as any, "buildNewTransaction");
      buildNewTransactionSpy.mockResolvedValue("test-txid");

      // Execute
      const result = await builder.buildTransaction(params);

      // Verify
      expect(result).toBe("test-txid");
      expect(testMfaManager.findActiveMfaAttempt).toHaveBeenCalledWith(123n);
      expect(buildNewTransactionSpy).toHaveBeenCalledWith(expect.any(Object), expect.any(Object));
    });

    it("should resume MFA flow when active MFA found", async () => {
      const params: TransactionParams = {
        fromAddress: "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh",
        toAddress: "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq",
        amount: 100000,
        actualAmount: 100000,
        dustThreshold: 1000,
        nonce: 123n,
      };

      const activeMfa = {
        id: 4,
        nonce: 123n,
        mfa_id: "test-mfa-id",
        psbtHex:
          "70736274ff0100a4020000000111111111111111111111111111111111111111111111111111111111111111110000000000ffffffff0111111111111111111111111111111111111111111111111111111111111111110000000000ffffffff00",
        expires_at: new Date(Date.now() + 3600000),
        created_at: new Date(),
        updated_at: new Date(),
        status: "pending" as any,
      };

      // Create a specific mock MFA manager for this test
      const testMfaManager = {
        findActiveMfaAttempt: jest.fn().mockResolvedValue(activeMfa),
        updateMfaStatus: jest.fn(),
        waitForMfaApproval: jest.fn(),
        completeSignatureWithReceipt: jest.fn(),
        signPsbtWithMfa: jest.fn().mockResolvedValue("signed-tx-hex"),
      };

      // Override the mock for this test
      const transactionModule = require("../../cubist/transaction");
      transactionModule.initializeCubeSignerWithMfa.mockResolvedValueOnce({
        signingKey: mockSigningKey,
        mfaManager: testMfaManager,
        client: {},
      });

      // Mock successful MFA resume
      const resumeMfaFlowSpy = jest.spyOn(builder as any, "resumeMfaFlow");
      resumeMfaFlowSpy.mockResolvedValue("test-txid");

      // Execute
      const result = await builder.buildTransaction(params);

      // Verify
      expect(result).toBe("test-txid");
      expect(testMfaManager.findActiveMfaAttempt).toHaveBeenCalledWith(123n);
      expect(resumeMfaFlowSpy).toHaveBeenCalledWith(activeMfa, expect.any(Object), expect.any(Object), params);
    });
  });
});
