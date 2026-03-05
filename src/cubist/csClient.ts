import * as cs from "@cubist-labs/cubesigner-sdk";
import * as csFs from "@cubist-labs/cubesigner-sdk-fs-storage";
import * as csSm from "@cubist-labs/cubesigner-sdk-secretsmanager-storage";
import logger from "../utils/proxyLogger";
import { cubeSignerConfig } from "../config/config";

/**
 * Simplified CubeSigner client factory with automatic mode detection
 * Combines singleton pattern with intelligent AWS/Legacy mode selection
 */
export class CubeSignerClient {
  private static instance: cs.CubeSignerClient | null = null;

  /**
   * Create or get singleton CubeSigner client with automatic configuration
   * @param token - Optional legacy token override
   * @returns Promise<CubeSignerClient | null>
   */
  static async create(token?: string): Promise<cs.CubeSignerClient | null> {
    // Return existing instance if already initialized
    if (this.instance) {
      return this.instance;
    }

    // Initialize new client
    this.instance = await this.initializeClient(token);
    return this.instance;
  }

  /**
   * Internal initialization method
   * @param token - Optional legacy token override
   * @returns Promise<cs.CubeSignerClient | null>
   */
  private static async initializeClient(token?: string): Promise<cs.CubeSignerClient | null> {
    try {
      const client = await this.createClient(token);

      // Validate client before caching
      const isValid = await validateCubeSignerClient(client);
      if (!isValid) {
        throw new Error("Invalid client configuration or organization not enabled");
      }

      logger.info("CubeSigner client initialized successfully", {
        mode: this.getMode(),
      });

      return client;
    } catch (error) {
      logger.error("CubeSigner client creation failed", {
        error: error instanceof Error ? error.message : String(error),
        mode: this.getMode(),
        useAwsRotation: cubeSignerConfig.USE_AWS_LAMBDA_ROTATION,
        hasSecretArn: !!cubeSignerConfig.AWS_SECRET_ARN,
      });
      return null;
    }
  }

  /**
   * Reset singleton instance (useful for testing or recovery)
   */
  static reset(): void {
    this.instance = null;
  }

  private static async createClient(token?: string): Promise<cs.CubeSignerClient> {
    // AWS Lambda rotation mode (production)
    if (cubeSignerConfig.USE_AWS_LAMBDA_ROTATION && cubeSignerConfig.AWS_SECRET_ARN) {
      logger.info("Creating CubeSigner client with AWS Lambda rotation", {
        secretArn: cubeSignerConfig.AWS_SECRET_ARN.substring(0, 50) + "...",
      });
      return cs.CubeSignerClient.create(new csSm.AwsSecretSessionManager(cubeSignerConfig.AWS_SECRET_ARN));
    }

    // Legacy session mode (development)
    logger.info("Creating CubeSigner client with legacy session management");
    const session = token ? new csFs.JsonFileSessionManager(token) : csFs.defaultSignerSessionManager();

    return cs.CubeSignerClient.create(session);
  }

  private static getMode(): string {
    return cubeSignerConfig.USE_AWS_LAMBDA_ROTATION && cubeSignerConfig.AWS_SECRET_ARN
      ? "aws-lambda-rotation"
      : "legacy-session";
  }
}

/**
 * Create a CubeSigner client with automatic AWS rotation detection
 * @param token - Optional legacy token for session management
 * @returns CubeSigner client or null if creation fails
 */
export async function createCubeSignerClient(token?: string | null): Promise<cs.CubeSignerClient | null> {
  return CubeSignerClient.create(token || undefined);
}

/**
 * Validate CubeSigner client configuration and permissions
 * @param client - CubeSigner client to validate
 * @returns true if client is valid and operational
 */
export async function validateCubeSignerClient(client: cs.CubeSignerClient): Promise<boolean> {
  try {
    const user = await client.user();
    if (!user.user_id || !user.org_ids || user.org_ids.length === 0) {
      logger.warn("Invalid user configuration", { user });
      return false;
    }

    // NOTE: Avoid org-level enabled validation here.
    // The SDK org accessor signature can vary by version and this check has
    // caused false negatives in production validation flow.

    logger.info("CubeSigner client validation successful", {
      userId: user.user_id,
      orgCount: user.org_ids.length,
    });

    return true;
  } catch (error) {
    logger.error("CubeSigner client validation failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

// Legacy export aliases for backward compatibility
export const createCubeSignerClientWithDefault = createCubeSignerClient;
