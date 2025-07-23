/**
 * MFA Manager for handling CubeSigner MFA approval workflows
 * Based on utxo-restaking implementation
 */

import * as cs from "@cubist-labs/cubesigner-sdk";
import * as bc from "bitcoinjs-lib";
import logger from "../utils/proxyLogger";
import { cubeSignerConfig } from "../config/config";
import { DBHelper } from "../utils/dbhelper";
import { MfaRequestInfo, MfaConfig, MfaApprovalResult, MfaStatus, MfaPollResult } from "../types/mfa";

// Re-export types for backward compatibility
export { MfaRequestInfo, MfaConfig, MfaApprovalResult, MfaStatus, MfaPollResult } from "../types/mfa";

// Database MFA attempt interface
export interface MfaAttempt {
  id: number;
  nonce: bigint;
  mfa_id: string;
  status: MfaStatus;
  expires_at: Date;
  created_at: Date;
  updated_at: Date;
  psbtHex?: string;
  transaction_data?: string;
}

export class MfaManager {
  private cubeSignerClient: cs.CubeSignerClient;
  private config: MfaConfig;

  constructor(client: cs.CubeSignerClient, config?: Partial<MfaConfig>) {
    this.cubeSignerClient = client;
    this.config = {
      timeoutMs: config?.timeoutMs || cubeSignerConfig.MFA_TIMEOUT || 900000, // 15 minutes
      pollingIntervalMs: config?.pollingIntervalMs || cubeSignerConfig.MFA_POLLING_INTERVAL || 10000, // 10 seconds
      maxRetries: config?.maxRetries || 3,
    };
  }

  /**
   * Wait for MFA approval with configurable timeout and polling interval
   */
  async waitForMfaApproval(mfaId: string, timeoutMs?: number, pollingIntervalMs?: number): Promise<any> {
    const timeout = timeoutMs || this.config.timeoutMs;
    const interval = pollingIntervalMs || this.config.pollingIntervalMs;

    const startTime = Date.now();
    let retryCount = 0;

    logger.info(`Waiting for MFA approval: ${mfaId}`);

    while (Date.now() - startTime < timeout) {
      try {
        const pollResult = await this.pollMfaStatus(mfaId);

        // Handle both enum and string values for compatibility
        const statusStr = pollResult.status.toString();

        switch (statusStr) {
          case MfaStatus.APPROVED:
          case "approved":
            logger.info(`MFA approved: ${mfaId}`);
            return pollResult.receipt;

          case MfaStatus.REJECTED:
          case "rejected":
            throw new Error(`MFA request rejected. MFA ID: ${mfaId}`);

          case MfaStatus.ERROR:
          case "error":
            throw new Error(`MFA request error: ${pollResult.error}. MFA ID: ${mfaId}`);

          case MfaStatus.PENDING:
          case "pending":
            // Only log every 30th retry to reduce noise
            if (retryCount % 30 === 0 && retryCount > 0) {
              logger.debug(`MFA pending: ${mfaId} (${retryCount + 1} attempts)`);
            }
            break;

          default:
            if (retryCount === 0) {
              logger.warn(`Unknown MFA status: ${pollResult.status} for ${mfaId}`);
            }
            break;
        }

        // Wait before next poll
        await this.delay(interval);
        retryCount++;
      } catch (error) {
        // If it's a rejection error, re-throw it immediately
        if (error instanceof Error && error.message.includes("MFA request rejected")) {
          throw error;
        }

        if (retryCount >= this.config.maxRetries) {
          logger.error(`MFA polling failed after ${this.config.maxRetries} retries: ${mfaId}`);
          throw new Error(`Max retries exceeded for MFA polling: ${mfaId}`);
        }

        await this.delay(interval);
        retryCount++;
      }
    }

    throw new Error(`MFA approval timeout. MFA ID: ${mfaId}`);
  }

  /**
   * Poll MFA status from CubeSigner
   */
  private async pollMfaStatus(mfaId: string): Promise<MfaPollResult> {
    try {
      const mfaRequest = await this.cubeSignerClient.apiClient.mfaGet(mfaId);
      // Check if MFA is approved by checking if we have a non-empty receipt
      if (!!mfaRequest.receipt) {
        return {
          status: MfaStatus.APPROVED,
          receipt: mfaRequest.receipt,
        };
      }

      return {
        status: MfaStatus.PENDING,
      };
    } catch (error) {
      return {
        status: MfaStatus.ERROR,
        error: `Failed to poll MFA status: ${error}`,
      };
    }
  }

  /**
   * List all pending MFA requests
   */
  async listPendingMfaRequests(): Promise<MfaRequestInfo[]> {
    try {
      const requests = await this.cubeSignerClient.apiClient.mfaList();

      return requests
        .filter((req) => {
          // Filter out approved requests (only those with non-empty receipt are truly approved)
          return !req.receipt;
        })
        .map((req) => ({
          id: req.id,
          receipt: req.receipt,
          approved: false,
          error: undefined,
        }));
    } catch (error) {
      logger.error(`Failed to list pending MFA requests: ${error}`);
      throw error;
    }
  }

  // Database operations for nonce-based MFA management

  /**
   * Find active MFA attempt for a nonce (pending or approved status)
   * @param nonce Transaction nonce
   * @returns MFA attempt info or null
   */
  async findActiveMfaAttempt(nonce: bigint): Promise<MfaAttempt | null> {
    try {
      const sql = `
        SELECT id, nonce, mfa_id, status, expires_at, created_at, updated_at, psbtHex, transaction_data
        FROM bitcoin_mfa_attempts
        WHERE nonce = ? AND status IN ('pending', 'approved')
        ORDER BY created_at DESC
        LIMIT 1
      `;

      const results = await DBHelper.queryMysql(sql, [nonce.toString()]);

      if (results.length === 0) {
        return null;
      }

      const row = results[0];
      return {
        id: row.id,
        nonce: BigInt(row.nonce),
        mfa_id: row.mfa_id,
        status: row.status as MfaStatus,
        expires_at: new Date(row.expires_at),
        created_at: new Date(row.created_at),
        updated_at: new Date(row.updated_at),
        psbtHex: row.psbtHex,
        transaction_data: row.transaction_data,
      };
    } catch (error) {
      logger.error(`Error finding MFA attempt for nonce ${nonce}:`, error);
      return null;
    }
  }

  /**
   * Create MFA attempt with psbtHex and transaction data for signBlob recovery
   * @param nonce Transaction nonce
   * @param mfaId MFA ID from CubeSigner
   * @param expiresAt MFA expiration time
   * @param psbtHex PSBT hex string from psbt.toHex()
   * @param transactionData Serialized transaction data for consistency
   */
  async createMfaAttempt(
    nonce: bigint,
    mfaId: string,
    expiresAt: Date,
    psbtHex?: string,
    transactionData?: string,
  ): Promise<void> {
    try {
      const sql = `
        INSERT INTO bitcoin_mfa_attempts (nonce, mfa_id, status, expires_at, psbtHex, transaction_data)
        VALUES (?, ?, 'pending', ?, ?, ?)
      `;

      await DBHelper.queryMysql(sql, [nonce.toString(), mfaId, expiresAt, psbtHex || null, transactionData || null]);

      logger.debug(`Created MFA attempt: ${mfaId} (nonce: ${nonce})`);
    } catch (error) {
      logger.error(`Error creating MFA attempt for nonce ${nonce}:`, error);
      throw error;
    }
  }

  /**
   * Update MFA status
   * @param mfaId MFA ID
   * @param status New status
   */
  async updateMfaStatus(mfaId: string, status: MfaStatus): Promise<void> {
    try {
      const sql = `
        UPDATE bitcoin_mfa_attempts
        SET status = ?, updated_at = CURRENT_TIMESTAMP
        WHERE mfa_id = ?
      `;

      await DBHelper.queryMysql(sql, [status, mfaId]);
      // Only log important status changes
      if (status === "broadcast_success" || status === "rejected") {
        logger.info(`MFA ${mfaId}: ${status}`);
      } else if (status === "broadcast_failed" || status === "expired") {
        logger.warn(`MFA ${mfaId}: ${status}`);
      }
    } catch (error) {
      logger.error(`Failed to update MFA status ${mfaId}:`, error);
      throw error;
    }
  }

  /**
   * Check if MFA is enabled (deprecated - always determined by CubeSigner policies)
   */
  static isMfaEnabled(): boolean {
    logger.warn("MfaManager.isMfaEnabled() is deprecated. MFA is determined by CubeSigner policies.");
    return true; // Always return true as MFA is policy-driven
  }

  /**
   * Update MFA configuration
   */
  updateConfig(config: Partial<MfaConfig>): void {
    this.config = {
      ...this.config,
      ...config,
    };
    logger.debug("MFA configuration updated");
  }

  /**
   * Get current MFA configuration
   */
  getConfig(): MfaConfig {
    return { ...this.config };
  }

  /**
   * Get MFA attempt info from database including psbtHex
   * @param mfaId MFA ID to retrieve
   * @returns MFA attempt with additional fields
   */
  async getMfaAttemptFromDb(mfaId: string): Promise<MfaAttempt> {
    try {
      const sql = `
        SELECT * FROM bitcoin_mfa_attempts
        WHERE mfa_id = ?
      `;

      const results = await DBHelper.queryMysql(sql, [mfaId]);

      if (results.length === 0) {
        throw new Error(`MFA request ${mfaId} not found in database`);
      }

      const row = results[0];
      return {
        ...row,
        nonce: BigInt(row.nonce),
        transaction_data: row.transaction_data,
        psbtHex: row.psbtHex,
      };
    } catch (error) {
      logger.error(`Failed to get MFA attempt ${mfaId}:`, error);
      throw error;
    }
  }

  /**
   * Get session management type for logging and debugging
   * @returns String describing current session management method
   */
  private getSessionType(): string {
    // This would need to be passed from the calling context or detected
    // For now, we'll use a simple check
    return process.env.USE_AWS_LAMBDA_ROTATION === "true" ? "AWS Lambda rotation" : "legacy session";
  }

  /**
   * Get CubeSigner client health status
   * Useful for monitoring session validity with AWS Lambda rotation
   */
  async getClientHealth(): Promise<{
    status: string;
    sessionType: string;
    timestamp: Date;
  }> {
    try {
      // Basic connectivity test
      await this.cubeSignerClient.user();
      return {
        status: "healthy",
        sessionType: this.getSessionType(),
        timestamp: new Date(),
      };
    } catch (error) {
      return {
        status: "unhealthy",
        sessionType: this.getSessionType(),
        timestamp: new Date(),
      };
    }
  }

  /**
   * Utility method to delay execution
   */
  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // PSBT Signing with MFA Support
  // These methods were previously in sigutil.ts but moved here to centralize MFA logic

  /**
   * Get a signing key by material ID (e.g., Bitcoin address)
   * This helper method demonstrates how to obtain cs.Key instances for signing
   *
   * @param {string} materialId - The material ID (address) of the key
   * @param {cs.KeyType} keyType - The key type (e.g., cs.Secp256k1.Btc)
   * @returns {Promise<cs.Key>} - The CubeSigner Key instance
   */
  async getSigningKey(materialId: string, keyType: cs.KeyType = cs.Secp256k1.Btc): Promise<cs.Key> {
    const org = this.cubeSignerClient.org();
    return await org.getKeyByMaterialId(keyType, materialId);
  }

  /**
   * Get all available signing keys for the current session
   * @returns {Promise<cs.Key[]>} - Array of available Key instances
   */
  async getAvailableKeys(): Promise<cs.Key[]> {
    const org = this.cubeSignerClient.org();
    return await org.keys();
  }

  /**
   * Enhanced PSBT signing with two-phase MFA support
   * Phase 1: Generate MFA ID, Phase 2: Complete signing with MFA receipt
   *
   * Example usage:
   * ```typescript
   * const mfaManager = new MfaManager(cubeSignerClient);
   *
   * // Get signing key by address
   * const signingKey = await mfaManager.getSigningKey("bc1qxxxxx...");
   *
   * // Sign PSBT with MFA
   * const signedTxHex = await mfaManager.signPsbtWithMfa(psbt, signingKey, nonce);
   * ```
   *
   * @param {bc.Psbt} psbt - The PSBT to be signed.
   * @param {cs.Key} fromKey - The CubeSigner Key instance used to sign the PSBT.
   * @param {bigint} nonce - Transaction nonce for MFA tracking
   * @param {object} options - Additional options for MFA handling
   * @returns {Promise<string>} - The hex-encoded signed transaction.
   */
  async signPsbtWithMfa(
    psbt: bc.Psbt,
    fromKey: cs.Key,
    nonce: bigint,
    options?: {
      onMfaRequired?: (mfaId: string) => Promise<any>;
    },
  ): Promise<string> {
    try {
      // Construct the PSBT signing request
      const psbtSignRequest: cs.PsbtSignRequest = {
        psbt: psbt.toHex(),
        sign_all_scripts: false, // Usually not required, especially for key spends
      };

      // Phase 1: First call to generate MFA ID
      logger.debug(`Phase 1: Generating MFA ID for nonce ${nonce}`);
      const phase1Response = await fromKey.signPsbt(psbtSignRequest);
      const mfaId = phase1Response.mfaId();

      if (!mfaId) {
        // No MFA required, direct signing
        logger.info(`Direct signing completed for nonce ${nonce}`);
        const signedPsbt = bc.Psbt.fromHex(phase1Response.data().psbt);
        signedPsbt.finalizeAllInputs();
        return signedPsbt.extractTransaction().toHex();
      }

      // MFA is required - store MFA attempt in database
      logger.info(`MFA required: ${mfaId}`);

      // Get MFA request info to use its expires_at timestamp
      const mfaRequest = await this.cubeSignerClient!.apiClient.mfaGet(mfaId);
      const expiresAt = new Date(mfaRequest.expires_at * 1000); // Convert Unix timestamp to Date

      // Store transaction data for recovery
      const transactionData = {
        psbtHex: psbt.toHex(),
        timestamp: new Date().toISOString(),
      };

      await this.createMfaAttempt(nonce, mfaId, expiresAt, psbt.toHex(), JSON.stringify(transactionData));

      // Wait for MFA approval
      const mfaReceipt = await this.waitForMfaApproval(mfaId);

      // Phase 2: Second call with MFA receipt to get actual signature
      logger.debug(`Phase 2: Completing signature for ${mfaId}`);
      const orgId = this.cubeSignerClient.org().id;
      const phase2Response = await fromKey.signPsbt(psbtSignRequest, {
        orgId,
        receipts: [{ id: mfaId, confirmation: mfaReceipt.confirmation }],
      });

      // Extract the signed PSBT from the response
      const finalSignedPsbt = bc.Psbt.fromHex(phase2Response.data().psbt);

      // Finalize all inputs in the signed PSBT
      finalSignedPsbt.finalizeAllInputs();

      // Extract the transaction and return its hex representation
      const txFromPsbt = finalSignedPsbt.extractTransaction().toHex();
      logger.info(`PSBT signing completed: ${mfaId}`);

      // Note: MFA status will be updated by caller based on actual broadcast result
      // This maintains separation of concerns - MFA Manager only handles signing

      return txFromPsbt;
    } catch (error) {
      logger.error(`PSBT signing with MFA failed:`, error);
      throw new Error(`PSBT signing failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Resume PSBT signing for existing MFA (recovery flow)
   * Used when MFA has already been initiated and we're recovering from crash
   *
   * @param {bc.Psbt} psbt - The PSBT to be signed.
   * @param {cs.Key} fromKey - The CubeSigner Key instance used to sign the PSBT.
   * @param {string} existingMfaId - Existing MFA ID from database
   * @returns {Promise<string>} - The hex-encoded signed transaction.
   */
  async resumePsbtSigningWithExistingMfa(psbt: bc.Psbt, fromKey: cs.Key, existingMfaId: string): Promise<string> {
    try {
      logger.debug(`Resuming PSBT signing: ${existingMfaId}`);

      // Check MFA status
      const mfaRequest = await this.getMfaRequestFromApi(existingMfaId);

      if (mfaRequest.approved && mfaRequest.receipt) {
        // MFA already approved - use receipt to complete signing
        logger.debug(`MFA ${existingMfaId} already approved, completing signature`);

        const psbtSignRequest: cs.PsbtSignRequest = {
          psbt: psbt.toHex(),
          sign_all_scripts: false,
        };

        // Phase 2: Call with existing MFA receipt
        const orgId = this.cubeSignerClient.org().id;
        const phase2Response = await fromKey.signPsbt(psbtSignRequest, {
          orgId,
          receipts: [{ id: existingMfaId, confirmation: mfaRequest.receipt.confirmation }],
        });

        const finalSignedPsbt = bc.Psbt.fromHex(phase2Response.data().psbt);
        finalSignedPsbt.finalizeAllInputs();

        const txHex = finalSignedPsbt.extractTransaction().toHex();
        logger.info(`PSBT signing resumed: ${existingMfaId}`);

        return txHex;
      } else {
        // MFA still pending - continue waiting
        logger.debug(`MFA ${existingMfaId} still pending, waiting for approval`);
        const mfaReceipt = await this.waitForMfaApproval(existingMfaId);

        const psbtSignRequest: cs.PsbtSignRequest = {
          psbt: psbt.toHex(),
          sign_all_scripts: false,
        };

        // Phase 2: Call with newly approved MFA receipt
        const orgId = this.cubeSignerClient.org().id;
        const phase2Response = await fromKey.signPsbt(psbtSignRequest, {
          orgId,
          receipts: [{ id: existingMfaId, confirmation: mfaReceipt.confirmation }],
        });

        const finalSignedPsbt = bc.Psbt.fromHex(phase2Response.data().psbt);
        finalSignedPsbt.finalizeAllInputs();

        const txHex = finalSignedPsbt.extractTransaction().toHex();
        logger.info(`PSBT signing completed: ${existingMfaId}`);

        return txHex;
      }
    } catch (error) {
      logger.error(`PSBT signing failed for ${existingMfaId}:`, error);
      throw new Error(
        `PSBT signing with existing MFA failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * Handle MFA response with custom callback support
   * Enhanced version that supports custom MFA handling logic and backward compatibility
   */
  async handleMfaResponse<T>(
    mfaResponse: cs.CubeSignerResponse<T>,
    options?: {
      onMfaRequired?: (mfaId: string) => Promise<any>;
    },
  ): Promise<T> {
    const mfaId = mfaResponse.mfaId();

    if (!mfaId) {
      // No MFA required, return the response data directly
      return mfaResponse.data();
    }

    const sessionType = this.getSessionType();
    logger.info(`MFA required: ${mfaId} (${sessionType})`);
    logger.info("Please approve the MFA request in your CubeSigner interface");

    try {
      // Use custom callback if provided
      if (options?.onMfaRequired) {
        return await options.onMfaRequired(mfaId);
      }

      // Default MFA handling
      const result = await this.waitForMfaApproval(mfaId, this.config.timeoutMs, this.config.pollingIntervalMs);
      logger.info(`MFA approved: ${mfaId}`);
      return result;
    } catch (error) {
      logger.error(`MFA approval failed: ${mfaId}`, error);
      throw error;
    }
  }

  /**
   * Get MFA request information from CubeSigner API
   * This method fetches live MFA status from CubeSigner service
   */
  async getMfaRequestFromApi(mfaId: string): Promise<MfaRequestInfo> {
    try {
      const mfaRequest = await this.cubeSignerClient.apiClient.mfaGet(mfaId);

      // Check if MFA is approved - only non-empty receipt indicates true approval
      const isApproved = !!mfaRequest.receipt;

      return {
        id: mfaId,
        receipt: mfaRequest.receipt,
        approved: isApproved,
        error: undefined,
      };
    } catch (error) {
      const errorMessage = `Failed to get MFA request info: ${error instanceof Error ? error.message : String(error)}`;

      return {
        id: mfaId,
        receipt: undefined,
        approved: false,
        error: errorMessage,
      };
    }
  }
}
