import * as cs from "@cubist-labs/cubesigner-sdk";
import { cubeSignerConfig } from "../config/config";
import logger from "../utils/proxyLogger";

/**
 * MFA request information interface
 */
export interface MfaRequestInfo {
  id: string;
  receipt?: any;
  approved: boolean;
  error?: string;
}

/**
 * MFA Manager class to handle Multi-Factor Authentication workflows
 * Manages MFA approval polling and completion for CubeSigner operations
 */
export class MfaManager {
  private client: cs.CubeSignerClient;

  constructor(client: cs.CubeSignerClient) {
    this.client = client;
  }

  /**
   * Wait for MFA approval with configurable polling
   * @param mfaId MFA request ID to monitor
   * @param timeoutMs Maximum time to wait for approval (optional, uses config default)
   * @param pollingIntervalMs Polling interval (optional, uses config default)
   * @returns Promise that resolves when MFA is approved or rejects on timeout/error
   */
  async waitForMfaApproval(mfaId: string, timeoutMs?: number, pollingIntervalMs?: number): Promise<any> {
    const timeout = timeoutMs || cubeSignerConfig.MFA_TIMEOUT;
    const interval = pollingIntervalMs || cubeSignerConfig.MFA_POLLING_INTERVAL;
    const startTime = Date.now();

    logger.info(`Waiting for MFA approval for request: ${mfaId} (timeout: ${timeout}ms)`);

    return new Promise((resolve, reject) => {
      const checkApproval = async () => {
        try {
          // Check if we've exceeded the timeout
          if (Date.now() - startTime > timeout) {
            reject(new Error(`MFA approval timeout after ${timeout}ms for request: ${mfaId}`));
            return;
          }

          // Get MFA request status
          const mfaInfo = await this.client.org().getMfaRequest(mfaId);
          const receipt = mfaInfo.receipt();

          if (receipt) {
            logger.info(`MFA request ${mfaId} approved successfully`);
            resolve(receipt);
            return;
          }

          // Check if request is still pending
          const cached = mfaInfo.cached;
          if (cached?.receipt) {
            logger.info(`MFA request ${mfaId} approved (from cache)`);
            resolve(cached.receipt);
            return;
          }

          // Request still pending, continue polling
          logger.debug(`MFA request ${mfaId} still pending, continuing to poll...`);
          setTimeout(checkApproval, interval);
        } catch (error) {
          logger.error(`Error checking MFA approval status for ${mfaId}:`, error);
          reject(new Error(`Failed to check MFA status: ${error instanceof Error ? error.message : "Unknown error"}`));
        }
      };

      // Start the polling process
      checkApproval();
    });
  }

  /**
   * Get MFA request information
   * @param mfaId MFA request ID
   * @returns MFA request information
   */
  async getMfaRequestInfo(mfaId: string): Promise<MfaRequestInfo> {
    try {
      const mfaRequest = await this.client.org().getMfaRequest(mfaId);
      const receipt = mfaRequest.receipt();

      return {
        id: mfaId,
        receipt: receipt,
        approved: !!receipt,
      };
    } catch (error) {
      logger.error(`Failed to get MFA request info for ${mfaId}:`, error);
      return {
        id: mfaId,
        approved: false,
        error: error instanceof Error ? error.message : "Unknown error",
      };
    }
  }

  /**
   * List all pending MFA requests for the current organization
   * @returns Array of pending MFA request information
   */
  async listPendingMfaRequests(): Promise<MfaRequestInfo[]> {
    try {
      const pendingRequests = await this.client.org().mfaRequests();
      const requestInfos: MfaRequestInfo[] = [];

      for (const request of pendingRequests) {
        const receipt = request.receipt();
        requestInfos.push({
          id: request.id,
          receipt: receipt,
          approved: !!receipt,
        });
      }

      logger.info(
        `Found ${requestInfos.length} MFA requests (${requestInfos.filter((r) => !r.approved).length} pending)`,
      );
      return requestInfos;
    } catch (error) {
      logger.error("Failed to list MFA requests:", error);
      throw new Error(`Failed to list MFA requests: ${error instanceof Error ? error.message : "Unknown error"}`);
    }
  }

  /**
   * Check if MFA is enabled based on response requirement
   * This is now determined by CubeSigner's response, not configuration
   * @deprecated This method is no longer needed as MFA is determined by CubeSigner response
   * @returns true (kept for backward compatibility)
   */
  static isMfaEnabled(): boolean {
    return true; // MFA determination is now based on CubeSigner response
  }

  /**
   * Handle MFA response from signing operations
   * When a signing operation returns 202 Accepted with MFA ID, this method manages the approval workflow
   * @param mfaResponse The MFA response from a signing operation
   * @returns Promise that resolves to the final signing result after MFA approval
   */
  async handleMfaResponse<T>(mfaResponse: cs.CubeSignerResponse<T>): Promise<T> {
    // Check if this is an MFA response (202 Accepted)
    if (mfaResponse.mfaId()) {
      const mfaId = mfaResponse.mfaId()!;
      logger.info(`Signing operation requires MFA approval. MFA ID: ${mfaId}`);

      // Wait for MFA approval
      await this.waitForMfaApproval(mfaId);

      // Execute the original request after approval
      const finalResponse = await mfaResponse.data();
      logger.info(`Signing operation completed after MFA approval`);
      return finalResponse;
    }

    // No MFA required, return the result directly
    return await mfaResponse.data();
  }
}

/**
 * Create an MFA manager instance
 * @param client CubeSigner client
 * @returns MfaManager instance
 */
export function createMfaManager(client: cs.CubeSignerClient): MfaManager {
  return new MfaManager(client);
}
