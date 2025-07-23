import { CubeSignerClient, createCubeSignerClient, validateCubeSignerClient } from "../../cubist/csClient";
import * as cs from "@cubist-labs/cubesigner-sdk";
import * as csFs from "@cubist-labs/cubesigner-sdk-fs-storage";
import * as csSm from "@cubist-labs/cubesigner-sdk-secretsmanager-storage";
import logger from "../../utils/proxyLogger";
import { cubeSignerConfig } from "../../config/config";

// Mock the CubeSigner SDK modules
jest.mock("@cubist-labs/cubesigner-sdk");
jest.mock("@cubist-labs/cubesigner-sdk-fs-storage");
jest.mock("@cubist-labs/cubesigner-sdk-secretsmanager-storage");
jest.mock("../../config/config");
// Mock logger with proper methods
jest.mock("../../utils/proxyLogger", () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}));

const mockedLogger = logger as jest.Mocked<typeof logger>;
const mockedCubeSignerConfig = cubeSignerConfig as jest.Mocked<typeof cubeSignerConfig>;

describe("csClient", () => {
  beforeEach(() => {
    jest.clearAllMocks();

    // Mock cubeSignerConfig
    Object.defineProperty(mockedCubeSignerConfig, "USE_AWS_LAMBDA_ROTATION", {
      value: false,
      configurable: true,
    });
    Object.defineProperty(mockedCubeSignerConfig, "AWS_SECRET_ARN", {
      value: null,
      configurable: true,
    });
  });

  describe("CubeSignerClient", () => {
    let mockClient: any;
    let mockOrg: any;

    beforeEach(() => {
      mockOrg = {
        keys: jest.fn().mockResolvedValue([]),
        enabled: jest.fn().mockResolvedValue(true),
      };

      mockClient = {
        org: jest.fn().mockReturnValue(mockOrg),
        user: jest.fn().mockResolvedValue({
          user_id: "test-user-id",
          org_ids: ["test-org-id"],
        }),
      };

      (cs.CubeSignerClient.create as jest.Mock).mockResolvedValue(mockClient);
      (csFs.defaultSignerSessionManager as jest.Mock).mockReturnValue({});

      // Reset singleton instance before each test
      CubeSignerClient.reset();
    });

    describe("create", () => {
      it("should create client successfully with legacy session", async () => {
        const result = await CubeSignerClient.create();

        expect(result).toBe(mockClient);
        expect(cs.CubeSignerClient.create).toHaveBeenCalledWith({});
        expect(mockClient.user).toHaveBeenCalled();
        expect(mockOrg.enabled).toHaveBeenCalled();
        expect(mockedLogger.info).toHaveBeenCalledWith("CubeSigner client initialized successfully", {
          mode: "legacy-session",
        });
      });

      it("should create client with AWS Lambda rotation when configured", async () => {
        // Mock AWS rotation config
        Object.defineProperty(mockedCubeSignerConfig, "USE_AWS_LAMBDA_ROTATION", {
          value: true,
          configurable: true,
        });
        Object.defineProperty(mockedCubeSignerConfig, "AWS_SECRET_ARN", {
          value: "test-secret-arn",
          configurable: true,
        });

        const mockSecretManager = {};
        (csSm.AwsSecretSessionManager as jest.Mock).mockReturnValue(mockSecretManager);

        const result = await CubeSignerClient.create();

        expect(result).toBe(mockClient);
        expect(csSm.AwsSecretSessionManager).toHaveBeenCalledWith("test-secret-arn");
        expect(cs.CubeSignerClient.create).toHaveBeenCalledWith(mockSecretManager);
        expect(mockedLogger.info).toHaveBeenCalledWith("CubeSigner client initialized successfully", {
          mode: "aws-lambda-rotation",
        });
      });

      it("should return existing client if already initialized (singleton)", async () => {
        // First call
        const result1 = await CubeSignerClient.create();
        // Second call
        const result2 = await CubeSignerClient.create();

        expect(result1).toBe(result2);
        expect(cs.CubeSignerClient.create).toHaveBeenCalledTimes(1);
      });

      it("should create client with custom token", async () => {
        const token = "test-token";
        const mockSession = {};
        (csFs.JsonFileSessionManager as jest.Mock).mockReturnValue(mockSession);

        const result = await CubeSignerClient.create(token);

        expect(result).toBe(mockClient);
        expect(csFs.JsonFileSessionManager).toHaveBeenCalledWith(token);
        expect(cs.CubeSignerClient.create).toHaveBeenCalledWith(mockSession);
      });

      it("should return null on error and log error", async () => {
        (cs.CubeSignerClient.create as jest.Mock).mockRejectedValue(new Error("Creation failed"));

        const result = await CubeSignerClient.create();

        expect(result).toBeNull();
        expect(mockedLogger.error).toHaveBeenCalledWith("CubeSigner client creation failed", {
          error: "Creation failed",
          mode: "legacy-session",
          useAwsRotation: false,
          hasSecretArn: false,
        });
      });

      it("should return null if client validation fails", async () => {
        mockClient.user.mockResolvedValue({
          user_id: null,
          org_ids: [],
        });

        const result = await CubeSignerClient.create();

        expect(result).toBeNull();
        expect(mockedLogger.error).toHaveBeenCalledWith(
          "CubeSigner client creation failed",
          expect.objectContaining({
            error: "Invalid client configuration or organization not enabled",
          }),
        );
      });
    });

    describe("reset", () => {
      it("should reset singleton instance", async () => {
        // Create client
        await CubeSignerClient.create();
        expect(cs.CubeSignerClient.create).toHaveBeenCalledTimes(1);

        // Reset and create again
        CubeSignerClient.reset();
        await CubeSignerClient.create();

        expect(cs.CubeSignerClient.create).toHaveBeenCalledTimes(2);
      });
    });
  });

  describe("createCubeSignerClient", () => {
    beforeEach(() => {
      // Reset singleton instance before each test
      CubeSignerClient.reset();
    });

    it("should delegate to CubeSignerClient.create", async () => {
      const mockClient = { test: "client" };
      jest.spyOn(CubeSignerClient, "create").mockResolvedValue(mockClient as any);

      const result = await createCubeSignerClient();

      expect(result).toBe(mockClient);
      expect(CubeSignerClient.create).toHaveBeenCalledWith(undefined);
    });

    it("should delegate to CubeSignerClient.create with token", async () => {
      const mockClient = { test: "client" };
      const token = "test-token";
      jest.spyOn(CubeSignerClient, "create").mockResolvedValue(mockClient as any);

      const result = await createCubeSignerClient(token);

      expect(result).toBe(mockClient);
      expect(CubeSignerClient.create).toHaveBeenCalledWith(token);
    });

    it("should handle null token", async () => {
      const mockClient = { test: "client" };
      jest.spyOn(CubeSignerClient, "create").mockResolvedValue(mockClient as any);

      const result = await createCubeSignerClient(null);

      expect(result).toBe(mockClient);
      expect(CubeSignerClient.create).toHaveBeenCalledWith(undefined);
    });
  });

  describe("validateCubeSignerClient", () => {
    let mockClient: any;
    let mockOrg: any;

    beforeEach(() => {
      mockOrg = {
        enabled: jest.fn().mockResolvedValue(true),
      };

      mockClient = {
        user: jest.fn().mockResolvedValue({
          user_id: "test-user-id",
          org_ids: ["test-org-id"],
        }),
        org: jest.fn().mockReturnValue(mockOrg),
      };
    });

    it("should validate client successfully", async () => {
      const result = await validateCubeSignerClient(mockClient);

      expect(result).toBe(true);
      expect(mockClient.user).toHaveBeenCalled();
      expect(mockClient.org).toHaveBeenCalled();
      expect(mockOrg.enabled).toHaveBeenCalled();
      expect(mockedLogger.info).toHaveBeenCalledWith("CubeSigner client validation successful", {
        userId: "test-user-id",
        orgCount: 1,
      });
    });

    it("should fail validation if user has no user_id", async () => {
      mockClient.user.mockResolvedValue({
        user_id: null,
        org_ids: ["test-org-id"],
      });

      const result = await validateCubeSignerClient(mockClient);

      expect(result).toBe(false);
      expect(mockedLogger.warn).toHaveBeenCalledWith("Invalid user configuration", {
        user: { user_id: null, org_ids: ["test-org-id"] },
      });
    });

    it("should fail validation if user has no org_ids", async () => {
      mockClient.user.mockResolvedValue({
        user_id: "test-user-id",
        org_ids: [],
      });

      const result = await validateCubeSignerClient(mockClient);

      expect(result).toBe(false);
      expect(mockedLogger.warn).toHaveBeenCalledWith("Invalid user configuration", {
        user: { user_id: "test-user-id", org_ids: [] },
      });
    });

    it("should fail validation if organization is not enabled", async () => {
      mockOrg.enabled.mockResolvedValue(false);

      const result = await validateCubeSignerClient(mockClient);

      expect(result).toBe(false);
      expect(mockedLogger.warn).toHaveBeenCalledWith("Organization is not enabled");
    });

    it("should fail validation on error", async () => {
      mockClient.user.mockRejectedValue(new Error("API error"));

      const result = await validateCubeSignerClient(mockClient);

      expect(result).toBe(false);
      expect(mockedLogger.error).toHaveBeenCalledWith("CubeSigner client validation failed", { error: "API error" });
    });
  });
});
