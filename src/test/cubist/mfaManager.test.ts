import { MfaManager, MfaRequestInfo } from "../../cubist/mfaManager";
import * as cs from "@cubist-labs/cubesigner-sdk";

// Mock the CubeSigner SDK
jest.mock("@cubist-labs/cubesigner-sdk");

describe("MfaManager", () => {
  let mockClient: any;
  let mockOrg: any;
  let mfaManager: MfaManager;

  beforeEach(() => {
    // Create mock organization
    mockOrg = {
      getMfaRequest: jest.fn(),
      mfaRequests: jest.fn(),
    };

    // Create mock client
    mockClient = {
      org: jest.fn().mockReturnValue(mockOrg),
    };

    mfaManager = new MfaManager(mockClient);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe("getMfaRequestInfo", () => {
    it("should return MFA request info when request exists", async () => {
      const mockMfaId = "test-mfa-id";
      const mockReceipt = { id: "receipt-id" } as cs.MfaRequestInfo;
      const mockMfaRequest = {
        receipt: jest.fn().mockReturnValue(mockReceipt),
      };

      mockOrg.getMfaRequest.mockResolvedValue(mockMfaRequest);

      const result = await mfaManager.getMfaRequestInfo(mockMfaId);

      expect(result).toEqual({
        id: mockMfaId,
        receipt: mockReceipt,
        approved: true,
      });
      expect(mockOrg.getMfaRequest).toHaveBeenCalledWith(mockMfaId);
    });

    it("should handle errors when getting MFA request info", async () => {
      const mockMfaId = "test-mfa-id";
      const mockError = new Error("Network error");

      mockOrg.getMfaRequest.mockRejectedValue(mockError);

      const result = await mfaManager.getMfaRequestInfo(mockMfaId);

      expect(result).toEqual({
        id: mockMfaId,
        approved: false,
        error: "Network error",
      });
    });
  });

  describe("listPendingMfaRequests", () => {
    it("should return list of MFA requests", async () => {
      const mockRequests = [
        {
          id: "mfa-1",
          receipt: jest.fn().mockReturnValue({ id: "receipt-1" }),
        },
        {
          id: "mfa-2",
          receipt: jest.fn().mockReturnValue(null),
        },
      ];

      mockOrg.mfaRequests.mockResolvedValue(mockRequests);

      const result = await mfaManager.listPendingMfaRequests();

      expect(result).toHaveLength(2);
      expect(result[0]).toEqual({
        id: "mfa-1",
        receipt: { id: "receipt-1" },
        approved: true,
      });
      expect(result[1]).toEqual({
        id: "mfa-2",
        receipt: null,
        approved: false,
      });
    });

    it("should throw error when listing fails", async () => {
      const mockError = new Error("API error");
      mockOrg.mfaRequests.mockRejectedValue(mockError);

      await expect(mfaManager.listPendingMfaRequests()).rejects.toThrow("Failed to list MFA requests: API error");
    });
  });

  describe("handleMfaResponse", () => {
    it("should handle non-MFA response directly", async () => {
      const mockResponse = {
        mfaId: jest.fn().mockReturnValue(null),
        data: jest.fn().mockResolvedValue("test-result"),
      };

      const result = await mfaManager.handleMfaResponse(mockResponse as any);

      expect(result).toBe("test-result");
      expect(mockResponse.data).toHaveBeenCalled();
    });

    it("should handle MFA response with approval workflow", async () => {
      const mockMfaId = "test-mfa-id";
      const mockResponse = {
        mfaId: jest.fn().mockReturnValue(mockMfaId),
        data: jest.fn().mockResolvedValue("final-result"),
      };

      const mockMfaRequest = {
        receipt: jest.fn().mockReturnValueOnce(null).mockReturnValue({ id: "receipt" }),
      };

      mockOrg.getMfaRequest.mockResolvedValue(mockMfaRequest);

      // Mock the approval process - first call returns null (pending), second call returns receipt (approved)
      jest.spyOn(mfaManager, "waitForMfaApproval").mockResolvedValue({ id: "receipt" } as any);

      const result = await mfaManager.handleMfaResponse(mockResponse as any);

      expect(result).toBe("final-result");
      expect(mockResponse.data).toHaveBeenCalled();
    });
  });

  describe("isMfaEnabled", () => {
    it("should return MFA configuration status", () => {
      // This test depends on the actual config, which might be mocked in a real test environment
      const enabled = MfaManager.isMfaEnabled();
      expect(typeof enabled).toBe("boolean");
    });
  });
});
