import { MfaManager, MfaRequestInfo } from "../../cubist/mfaManager";
import * as cs from "@cubist-labs/cubesigner-sdk";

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

  describe("getMfaRequestInfo", () => {
    it("should return MFA request info when request exists and is approved", async () => {
      const mockMfaId = "test-mfa-id";
      const mockReceipt = { id: "receipt-id" };
      const mockMfaRequest = {
        receipt: mockReceipt,
        status: {
          count: 1,
          num_auth_factors: 1,
        },
      };

      mockClient.apiClient.mfaGet.mockResolvedValue(mockMfaRequest);

      const result = await mfaManager.getMfaRequestFromApi(mockMfaId);

      expect(result).toEqual({
        id: mockMfaId,
        receipt: mockReceipt,
        approved: true,
        error: undefined,
      });
      expect(mockClient.apiClient.mfaGet).toHaveBeenCalledWith(mockMfaId);
    });

    it("should return MFA request info when request exists but not approved (no receipt)", async () => {
      const mockMfaId = "test-mfa-id";
      const mockMfaRequest = {
        receipt: undefined,
        status: {
          count: 1, // Even with sufficient count, without receipt it's not approved
          num_auth_factors: 1,
        },
      };

      mockClient.apiClient.mfaGet.mockResolvedValue(mockMfaRequest);

      const result = await mfaManager.getMfaRequestFromApi(mockMfaId);

      expect(result).toEqual({
        id: mockMfaId,
        receipt: undefined,
        approved: false,
        error: undefined,
      });
    });

    it("should return error when MFA request does not exist", async () => {
      const mockMfaId = "nonexistent-id";
      const mockError = new Error("MFA request not found");

      mockClient.apiClient.mfaGet.mockRejectedValue(mockError);

      const result = await mfaManager.getMfaRequestFromApi(mockMfaId);

      expect(result).toEqual({
        id: mockMfaId,
        receipt: undefined,
        approved: false,
        error: "Failed to get MFA request info: MFA request not found",
      });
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

  // Note: Following monitoring methods have been removed from MfaManager:
  // - getMfaStatistics (now available via API routes)
  // - cleanupExpiredAttempts (now available via API routes)
  // - cancelMfaRequest (monitoring functionality removed)
});
