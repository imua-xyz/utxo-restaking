import {
  EnhancedCubeSignerClient,
  CubeSignerClientConfig,
  createCubeSignerClient,
  validateCubeSignerClient,
} from "../../cubist/csClient";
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

  describe("EnhancedCubeSignerClient", () => {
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
    });

    describe("constructor", () => {
      it("should initialize with default config", () => {
        const client = new EnhancedCubeSignerClient();

        expect(client).toBeInstanceOf(EnhancedCubeSignerClient);
      });

      it("should initialize with custom config", () => {
        const config: CubeSignerClientConfig = {
          useAwsRotation: true,
          secretArn: "test-arn",
          legacyToken: "test-token",
        };

        const client = new EnhancedCubeSignerClient(config);

        expect(client).toBeInstanceOf(EnhancedCubeSignerClient);
      });
    });

    describe("initialize", () => {
      it("should initialize client successfully with legacy session", async () => {
        const client = new EnhancedCubeSignerClient();
        const result = await client.initialize();

        expect(result).toBe(mockClient);
        expect(cs.CubeSignerClient.create).toHaveBeenCalledWith({});
        expect(mockOrg.keys).toHaveBeenCalled();
        expect(mockedLogger.info).toHaveBeenCalledWith("CubeSigner client initialized successfully", {
          mode: "legacy-session",
        });
      });

      it("should initialize client with AWS Lambda rotation", async () => {
        const config: CubeSignerClientConfig = {
          useAwsRotation: true,
          secretArn: "test-secret-arn",
        };

        const mockSecretManager = {};
        (csSm.AwsSecretSessionManager as jest.Mock).mockReturnValue(mockSecretManager);

        const client = new EnhancedCubeSignerClient(config);
        const result = await client.initialize();

        expect(result).toBe(mockClient);
        expect(csSm.AwsSecretSessionManager).toHaveBeenCalledWith("test-secret-arn");
        expect(cs.CubeSignerClient.create).toHaveBeenCalledWith(mockSecretManager);
      });

      it("should return existing client if already initialized", async () => {
        const client = new EnhancedCubeSignerClient();

        // First call
        const result1 = await client.initialize();
        // Second call
        const result2 = await client.initialize();

        expect(result1).toBe(result2);
        expect(cs.CubeSignerClient.create).toHaveBeenCalledTimes(1);
      });

      it("should fail if client validation fails", async () => {
        mockOrg.keys.mockRejectedValue(new Error("Validation failed"));

        const client = new EnhancedCubeSignerClient();

        await expect(client.initialize()).rejects.toThrow("Client validation failed");
      });
    });

    describe("getClient", () => {
      it("should return initialized client", async () => {
        const client = new EnhancedCubeSignerClient();
        await client.initialize();

        const result = client.getClient();

        expect(result).toBe(mockClient);
      });

      it("should throw error if client not initialized", () => {
        const client = new EnhancedCubeSignerClient();

        expect(() => client.getClient()).toThrow("CubeSigner client not initialized. Call initialize() first.");
      });
    });

    describe("reset", () => {
      it("should reset client instance", async () => {
        const client = new EnhancedCubeSignerClient();
        await client.initialize();

        client.reset();

        expect(() => client.getClient()).toThrow("CubeSigner client not initialized. Call initialize() first.");
      });
    });
  });

  describe("createCubeSignerClient", () => {
    let mockClient: any;

    beforeEach(() => {
      mockClient = {
        org: jest.fn().mockReturnValue({
          keys: jest.fn().mockResolvedValue([]),
        }),
      };

      (cs.CubeSignerClient.create as jest.Mock).mockResolvedValue(mockClient);
      (csFs.defaultSignerSessionManager as jest.Mock).mockReturnValue({});
    });

    it("should create client successfully", async () => {
      const result = await createCubeSignerClient();

      expect(result).toBe(mockClient);
      expect(cs.CubeSignerClient.create).toHaveBeenCalled();
    });

    it("should create client with legacy token", async () => {
      const token = "test-token";
      const mockSession = {};
      (csFs.JsonFileSessionManager as jest.Mock).mockReturnValue(mockSession);

      const result = await createCubeSignerClient(token);

      expect(result).toBe(mockClient);
      expect(csFs.JsonFileSessionManager).toHaveBeenCalledWith(token);
    });

    it("should return null on error and log error", async () => {
      (cs.CubeSignerClient.create as jest.Mock).mockRejectedValue(new Error("Creation failed"));

      const result = await createCubeSignerClient();

      expect(result).toBeNull();
      expect(mockedLogger.error).toHaveBeenCalledWith("Failed to create CubeSigner client", {
        useAwsRotation: false,
        hasSecretArn: false,
        error: "Creation failed",
      });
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
