import { MfaManager } from "../../cubist/mfaManager";
import * as cs from "@cubist-labs/cubesigner-sdk";
import * as bc from "bitcoinjs-lib";

// Mock the CubeSigner SDK
jest.mock("@cubist-labs/cubesigner-sdk");

describe("MfaManager", () => {
  let mockClient: any;
  let mfaManager: MfaManager;

  beforeEach(() => {
    // Create mock API client
    const mockApiClient = {
      mfaGet: jest.fn(),
      mfaList: jest.fn(),
    };

    // Create mock client
    mockClient = {
      apiClient: mockApiClient,
    };

    mfaManager = new MfaManager(mockClient);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe("getMfaRequestFromApi", () => {
    it("should return CubeSigner MFA request directly when request exists", async () => {
      const mockMfaId = "test-mfa-id";
      const mockReceipt = { id: "receipt-id" };
      const mockMfaRequest = {
        receipt: mockReceipt,
        expires_at: 1234567890,
        status: {
          count: 1,
          num_auth_factors: 1,
        },
      };

      mockClient.apiClient.mfaGet.mockResolvedValue(mockMfaRequest);

      const result = await mfaManager.getMfaRequestFromApi(mockMfaId);

      expect(result).toEqual(mockMfaRequest);
      expect(mockClient.apiClient.mfaGet).toHaveBeenCalledWith(mockMfaId);
    });

    it("should throw error when MFA request does not exist", async () => {
      const mockMfaId = "nonexistent-id";
      const mockError = new Error("MFA request not found");

      mockClient.apiClient.mfaGet.mockRejectedValue(mockError);

      await expect(mfaManager.getMfaRequestFromApi(mockMfaId)).rejects.toThrow("MFA request not found");
    });
  });

  describe("handleMfaResponse", () => {
    it("should handle non-MFA response directly", async () => {
      const mockResponse = {
        mfaId: jest.fn().mockReturnValue(null),
        data: jest.fn().mockReturnValue("test-result"),
      };

      const result = await mfaManager.handleMfaResponse(mockResponse as any);

      expect(result).toBe("test-result");
      expect(mockResponse.mfaId).toHaveBeenCalled();
      expect(mockResponse.data).toHaveBeenCalled();
    });

    it("should handle MFA response with approval", async () => {
      const mockMfaId = "test-mfa-id";
      const mockResponse = {
        mfaId: jest.fn().mockReturnValue(mockMfaId),
        data: jest.fn().mockReturnValue("mfa-result"),
      };

      // Mock the MFA approval flow
      const mockMfaRequest = {
        receipt: { id: "receipt-id" },
        status: { count: 1, num_auth_factors: 1 },
      };
      mockClient.apiClient.mfaGet.mockResolvedValue(mockMfaRequest);

      const result = await mfaManager.handleMfaResponse(mockResponse as any);

      expect(result).toEqual({ id: "receipt-id" });
    });
  });

  describe("isMfaEnabled", () => {
    it("should return true and log deprecation warning", () => {
      const consoleSpy = jest.spyOn(console, "warn").mockImplementation();

      const result = MfaManager.isMfaEnabled();

      expect(result).toBe(true);
      expect(consoleSpy).toHaveBeenCalled();

      consoleSpy.mockRestore();
    });
  });

  describe("completeSignatureWithReceipt", () => {
    let mockSigningKey: any;
    let mockPsbt: any;

    beforeEach(() => {
      mockSigningKey = {
        signPsbt: jest.fn(),
      };

      // Mock PSBT methods to avoid bitcoinjs-lib parsing
      mockPsbt = {
        toHex: jest.fn().mockReturnValue("mock-psbt-hex"),
        finalizeAllInputs: jest.fn(),
        extractTransaction: jest.fn().mockReturnValue({
          toHex: jest.fn().mockReturnValue("signed-tx-hex"),
        }),
      };

      // Mock bitcoinjs-lib PSBT.fromHex to avoid parsing errors
      jest.spyOn(bc.Psbt, "fromHex").mockReturnValue(mockPsbt as any);

      // Mock org method
      mockClient.org = jest.fn().mockReturnValue({ id: "test-org-id" });
    });

    it("should complete signature successfully with valid receipt", async () => {
      const mfaId = "test-mfa-id";
      const receipt = { confirmation: "test-confirmation" };
      const mockResponse = {
        data: jest.fn().mockReturnValue({
          psbt: "signed-psbt-hex",
        }),
      };

      mockSigningKey.signPsbt.mockResolvedValue(mockResponse);

      const result = await mfaManager.completeSignatureWithReceipt(mockPsbt, mockSigningKey, mfaId, receipt);

      expect(result).toBe("signed-tx-hex");
      expect(mockSigningKey.signPsbt).toHaveBeenCalledWith(
        {
          psbt: "mock-psbt-hex",
          sign_all_scripts: false,
        },
        {
          orgId: "test-org-id",
          receipts: [{ id: mfaId, confirmation: "test-confirmation" }],
        },
      );
      expect(mockPsbt.finalizeAllInputs).toHaveBeenCalled();
    });

    it("should throw error when receipt is null", async () => {
      const mfaId = "test-mfa-id";
      const receipt = null;

      await expect(mfaManager.completeSignatureWithReceipt(mockPsbt, mockSigningKey, mfaId, receipt)).rejects.toThrow(
        "Signature completion failed: Cannot read properties of null",
      );
    });

    it("should throw error when receipt missing confirmation", async () => {
      const mfaId = "test-mfa-id";
      const receipt = { id: "receipt-id" }; // Missing confirmation

      await expect(mfaManager.completeSignatureWithReceipt(mockPsbt, mockSigningKey, mfaId, receipt)).rejects.toThrow(
        "Signature completion failed: Cannot read properties of undefined",
      );
    });

    it("should handle signing errors with proper error classification", async () => {
      const mfaId = "test-mfa-id";
      const receipt = { confirmation: "test-confirmation" };
      const signingError = new Error("Signing failed");

      mockSigningKey.signPsbt.mockRejectedValue(signingError);

      await expect(mfaManager.completeSignatureWithReceipt(mockPsbt, mockSigningKey, mfaId, receipt)).rejects.toThrow(
        "Signature completion failed: Signing failed",
      );
    });

    it("should handle invalid response from CubeSigner", async () => {
      const mfaId = "test-mfa-id";
      const receipt = { confirmation: "test-confirmation" };
      const mockResponse = {
        data: jest.fn().mockReturnValue(null), // Invalid response
      };

      mockSigningKey.signPsbt.mockResolvedValue(mockResponse);

      await expect(mfaManager.completeSignatureWithReceipt(mockPsbt, mockSigningKey, mfaId, receipt)).rejects.toThrow(
        "Signature completion failed: Cannot read properties of null",
      );
    });
  });

  // Note: Following monitoring methods have been removed from MfaManager:
  // - getMfaStatistics (now available via API routes)
  // - cleanupExpiredAttempts (now available via API routes)
  // - cancelMfaRequest (monitoring functionality removed)
});
