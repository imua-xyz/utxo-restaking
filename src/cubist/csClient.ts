import * as cs from "@cubist-labs/cubesigner-sdk";
import * as csFs from "@cubist-labs/cubesigner-sdk-fs-storage";
import * as csSm from "@cubist-labs/cubesigner-sdk-secretsmanager-storage";
import logger from "../utils/proxyLogger";
import { cubeSignerConfig } from "../config/config";

/**
 * Configuration options for CubeSigner client initialization
 */
export interface CubeSignerClientConfig {
  useAwsRotation?: boolean;
  secretArn?: string;
  legacyToken?: string;
}

/**
 * Enhanced CubeSigner client with AWS Lambda rotation support
 */
export class EnhancedCubeSignerClient {
  private client: cs.CubeSignerClient | null = null;
  private config: CubeSignerClientConfig;

  constructor(config: CubeSignerClientConfig = {}) {
    this.config = {
      useAwsRotation: config.useAwsRotation ?? cubeSignerConfig.USE_AWS_LAMBDA_ROTATION,
      secretArn: config.secretArn ?? cubeSignerConfig.AWS_SECRET_ARN ?? undefined,
      legacyToken: config.legacyToken,
    };
  }

  /**
   * Initialize CubeSigner client
   */
  async initialize(): Promise<cs.CubeSignerClient> {
    if (this.client) {
      return this.client;
    }

    this.client = await this.createClient();

    // Validate client by testing a simple operation
    await this.validateClient(this.client);

    logger.info("CubeSigner client initialized successfully", {
      mode: this.getClientMode(),
    });

    return this.client;
  }

  private async createClient(): Promise<cs.CubeSignerClient> {
    // AWS Lambda rotation mode (preferred for production)
    if (this.shouldUseAwsRotation()) {
      logger.info("Creating CubeSigner client with AWS Lambda rotation", {
        secretArn: this.config.secretArn!.substring(0, 50) + "...",
      });
      return await cs.CubeSignerClient.create(new csSm.AwsSecretSessionManager(this.config.secretArn!));
    }

    // Legacy session management mode
    logger.info("Creating CubeSigner client with legacy session management");
    const session = this.config.legacyToken
      ? new csFs.JsonFileSessionManager(this.config.legacyToken)
      : csFs.defaultSignerSessionManager();

    return await cs.CubeSignerClient.create(session);
  }

  private async validateClient(client: cs.CubeSignerClient): Promise<void> {
    try {
      const org = client.org();
      await org.keys(); // Simple test operation
      logger.debug("Client validation successful");
    } catch (error) {
      throw new Error(`Client validation failed: ${error}`);
    }
  }

  private shouldUseAwsRotation(): boolean {
    return !!(this.config.useAwsRotation && this.config.secretArn);
  }

  private getClientMode(): string {
    return this.shouldUseAwsRotation() ? "aws-lambda-rotation" : "legacy-session";
  }

  /**
   * Get the initialized client instance
   */
  getClient(): cs.CubeSignerClient {
    if (!this.client) {
      throw new Error("CubeSigner client not initialized. Call initialize() first.");
    }
    return this.client;
  }

  /**
   * Reset client instance for testing or recovery
   */
  reset(): void {
    this.client = null;
  }
}

/**
 * Create a CubeSigner client with automatic AWS rotation detection
 * @param token - Optional legacy token for session management
 * @returns CubeSigner client or null if creation fails
 */
export async function createCubeSignerClient(token?: string | null): Promise<cs.CubeSignerClient | null> {
  try {
    const clientManager = new EnhancedCubeSignerClient({
      legacyToken: token || undefined,
    });

    return await clientManager.initialize();
  } catch (error) {
    logger.error("Failed to create CubeSigner client", {
      useAwsRotation: cubeSignerConfig.USE_AWS_LAMBDA_ROTATION,
      hasSecretArn: !!cubeSignerConfig.AWS_SECRET_ARN,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/**
 * Validate CubeSigner client configuration and permissions
 * @param client - CubeSigner client to validate
 * @returns true if client is valid and operational
 */
export async function validateCubeSignerClient(client: cs.CubeSignerClient): Promise<boolean> {
  try {
    const user = await client.user();
    const org = client.org();

    if (!user.user_id || !user.org_ids || user.org_ids.length === 0) {
      logger.warn("Invalid user configuration", { user });
      return false;
    }

    const orgEnabled = await org.enabled();
    if (!orgEnabled) {
      logger.warn("Organization is not enabled");
      return false;
    }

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

// Legacy exports for backward compatibility
export const createCubeSignerClientWithDefault = createCubeSignerClient;
export const createCubeSignerClientLegacy = createCubeSignerClient;
