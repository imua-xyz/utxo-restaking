// transaction.ts

import * as bc from "bitcoinjs-lib";
import * as cs from "@cubist-labs/cubesigner-sdk";
import * as ecc from "@bitcoin-js/tiny-secp256k1-asmjs";
import { getNetworkFromAddress, estimateFee, type Utxo, addInputBasedOnAddressType } from "../utils/sigutil";
import { getFeeRate, getUtxos, postTransaction, getTransactionDetails } from "../network/network";
import { transferConfig, cubeSignerConfig, btcConfig } from "../config/config";
import { createCubeSignerClient } from "./csClient";
import { MfaManager, MfaStatus } from "./mfaManager";
import { CrossChainTx } from "../types/crossChainTxTypes";
import logger from "../utils/proxyLogger";

// Initialize Bitcoin ECC library
bc.initEccLib(ecc);

/**
 * Interface for transaction building parameters
 */
interface TransactionParams {
  fromAddress: string;
  toAddress: string;
  amount: number; //required amount to send
  actualAmount: number; // actual amount to send
  dustThreshold: number;
  nonce: bigint; // Nonce for transaction tracking and MFA recovery
}

/**
 * Interface for processed UTXO results with pre-calculated fee and actual amount
 */
interface ProcessedUtxos {
  selectedUtxos: Utxo[];
  totalAmount: number;
  calculatedFee: number; // Pre-calculated fee to avoid recalculation
  actualAmount: number; // Actual amount to send (may be adjusted)
  change: number; // Change amount (may be 0 if below dust threshold)
}

/**
 * Interface for transaction calculation result
 */
interface TransactionCalculation {
  fee: number;
  change: number;
  selectedUtxos: Utxo[];
  actualAmount: number;
}
/**
 * Initialize CubeSigner client and MFA manager with connectivity validation
 * This function combines client initialization, key validation, and MFA manager setup
 * @param fromAddress The address that needs to be signed
 * @returns Promise resolving to object with signing key and MFA manager
 * @throws Error if CubeSigner is not accessible or signing key not found
 */
async function initializeCubeSignerWithMfa(fromAddress: string): Promise<{
  signingKey: cs.Key;
  mfaManager: MfaManager;
  client: cs.CubeSignerClient;
}> {
  try {
    // Create CubeSigner client (single initialization)
    const client = await createCubeSignerClient(cubeSignerConfig.CUBE_SIGNER_TOKEN);
    if (!client) {
      throw new Error("Failed to create CubeSigner client - client initialization failed");
    }

    // Get signing keys to verify connectivity
    const keys = await client.sessionKeys();
    if (!keys || keys.length === 0) {
      throw new Error("CubeSigner client connected but no session keys available");
    }

    // Find the specific signing key for the address
    const signingKey = keys.find((key) => key.materialId === fromAddress);
    if (!signingKey) {
      throw new Error(
        `No signing key found for address ${fromAddress}. Available keys: ${keys.map((k) => k.materialId).join(", ")}`,
      );
    }

    // Initialize MFA manager with the same client instance
    const mfaManager = new MfaManager(client);

    logger.info(`CubeSigner connectivity validated and MFA manager initialized for address: ${fromAddress}`);

    return {
      signingKey,
      mfaManager,
      client,
    };
  } catch (error) {
    logger.error(`CubeSigner initialization failed for address ${fromAddress}:`, error);
    throw new Error(`CubeSigner initialization failed: ${error instanceof Error ? error.message : "Unknown error"}`);
  }
}
/**
 * UTXO Manager for preventing double spending
 * Manages locked UTXOs to avoid conflicts between concurrent transactions
 */
class UtxoManager {
  private static lockedUtxos: Set<string> = new Set();
  private static lockTimeouts: Map<string, NodeJS.Timeout> = new Map();
  private static readonly LOCK_TIMEOUT = 300000; // 5 minutes
  /**
   * Lock a UTXO to prevent double spending
   * @param txid Transaction ID of the UTXO
   * @param vout Output index of the UTXO
   * @returns true if successfully locked, false if already locked
   */
  static lockUtxo(txid: string, vout: number): boolean {
    const key = `${txid}:${vout}`;
    if (this.lockedUtxos.has(key)) {
      return false; // UTXO already locked
    }
    this.lockedUtxos.add(key);
    // Set auto-unlock timeout to prevent permanent locks
    const timeout = setTimeout(() => {
      this.unlockUtxo(txid, vout);
    }, this.LOCK_TIMEOUT);
    this.lockTimeouts.set(key, timeout);
    return true;
  }
  /**
   * Unlock a UTXO
   * @param txid Transaction ID of the UTXO
   * @param vout Output index of the UTXO
   */
  static unlockUtxo(txid: string, vout: number): void {
    const key = `${txid}:${vout}`;
    this.lockedUtxos.delete(key);
    const timeout = this.lockTimeouts.get(key);
    if (timeout) {
      clearTimeout(timeout);
      this.lockTimeouts.delete(key);
    }
  }
  /**
   * Check if a UTXO is locked
   * @param txid Transaction ID of the UTXO
   * @param vout Output index of the UTXO
   * @returns true if locked, false otherwise
   */
  static isLocked(txid: string, vout: number): boolean {
    const key = `${txid}:${vout}`;
    return this.lockedUtxos.has(key);
  }
  /**
   * Unlock multiple UTXOs
   * @param utxos Array of UTXOs to unlock
   */
  static unlockUtxos(utxos: Utxo[]): void {
    utxos.forEach((utxo) => {
      this.unlockUtxo(utxo.txid, utxo.vout);
    });
  }
  /**
   * Mark UTXOs as spent and remove from lock management
   * Used when transaction is successfully broadcast (has txid)
   * @param utxos Array of UTXOs that have been spent
   */
  static markUtxosAsSpent(utxos: Utxo[]): void {
    utxos.forEach((utxo) => {
      const key = `${utxo.txid}:${utxo.vout}`;
      this.lockedUtxos.delete(key);
      const timeout = this.lockTimeouts.get(key);
      if (timeout) {
        clearTimeout(timeout);
        this.lockTimeouts.delete(key);
      }
    });
    logger.info(`Marked ${utxos.length} UTXOs as spent - they are now consumed by the transaction`);
  }
  /**
   * Lock multiple UTXOs atomically
   * @param utxos Array of UTXOs to lock
   * @returns true if all UTXOs were successfully locked, false otherwise
   */
  static lockUtxos(utxos: Utxo[]): boolean {
    const lockedKeys: string[] = [];
    // Try to lock all UTXOs
    for (const utxo of utxos) {
      const key = `${utxo.txid}:${utxo.vout}`;
      if (this.lockedUtxos.has(key)) {
        // Rollback: unlock previously locked UTXOs
        lockedKeys.forEach((lockedKey) => {
          const [txid, vout] = lockedKey.split(":");
          this.unlockUtxo(txid, parseInt(vout));
        });
        return false;
      }
      // Lock this UTXO
      this.lockedUtxos.add(key);
      lockedKeys.push(key);
      // Set auto-unlock timeout
      const timeout = setTimeout(() => {
        this.unlockUtxo(utxo.txid, utxo.vout);
      }, this.LOCK_TIMEOUT);
      this.lockTimeouts.set(key, timeout);
    }
    return true;
  }
}

/**
 * Enhanced Transaction Queue with proper error handling
 * Ensures transactions are processed sequentially to avoid conflicts
 */
class TransactionQueue {
  private static queue: Promise<void> = Promise.resolve();

  /**
   * Execute a function in the transaction queue with proper error handling
   * @param fn Function to execute
   * @returns Promise resolving to the function result
   */
  static async execute<T>(fn: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.queue = this.queue
        .then(async () => {
          try {
            const result = await fn();
            resolve(result);
          } catch (error) {
            reject(error);
          }
        })
        .catch((error) => {
          // Log queue errors but don't propagate to next item
          logger.error("Transaction queue error:", error);
        });
    });
  }
}

/**
 * Bitcoin Transaction Builder class
 * Handles the construction, signing, and broadcasting of Bitcoin transactions
 * Each instance creates isolated transactions without state pollution
 */
class BitcoinTransactionBuilder {
  private network: bc.Network;
  private baseUrl: string;
  private readonly txCache: Map<string, any>;
  private mfaManager: MfaManager | null = null;

  /**
   * Constructor initializes the transaction builder with network and base URL
   * @param network Bitcoin network configuration
   * @param baseUrl Base URL for API requests
   */
  constructor(network: bc.Network, baseUrl: string) {
    this.network = network;
    this.baseUrl = baseUrl;
    this.txCache = new Map();
  }

  /**
   * Initialize PSBT with default settings
   * Sets version and locktime for the transaction
   */
  private initializePsbt(psbt: bc.Psbt): void {
    psbt.setVersion(2);
    psbt.setLocktime(0);
  }

  /**
   * Get current network fee rate
   * getFeeRate has default value, so we can safely call it without additional fallback
   * @returns Promise resolving to current fee rate
   */
  private async getCurrentFeeRate(): Promise<number> {
    try {
      const feeRate = await getFeeRate(this.baseUrl);
      return feeRate;
    } catch (error) {
      logger.error(`Failed to get current fee rate: ${error}`);
      throw error;
    }
  }

  /**
   * Main method to build and execute a transaction
   * Handles the entire transaction lifecycle including UTXO selection,
   * fee calculation, and transaction signing with MFA recovery support
   * @param params Transaction parameters
   * @returns Promise resolving to transaction ID
   * @throws Error if transaction building fails
   */
  async buildTransaction(params: TransactionParams): Promise<string> {
    const { fromAddress, dustThreshold, nonce } = params;
    try {
      // Validate the transaction amount
      this.validateAmount(params.amount, dustThreshold);

      // Step 1: Initialize CubeSigner and MFA manager (single initialization)
      const { signingKey, mfaManager } = await initializeCubeSignerWithMfa(fromAddress);

      // Set MFA manager on class instance for later use
      this.mfaManager = mfaManager;

      // Step 2: Check for MFA recovery
      const activeMfa = await mfaManager.findActiveMfaAttempt(nonce);
      if (activeMfa) {
        logger.info(`Found active MFA for nonce ${nonce}, resuming MFA flow`);
        return await this.resumeMfaFlow(activeMfa, mfaManager, signingKey, params);
      }

      // Step 3: No active MFA found, proceed with new transaction
      logger.debug(`No active MFA found for nonce ${nonce}, proceeding with new transaction`);
      return await this.buildNewTransaction(params, signingKey);
    } catch (error) {
      logger.error("Transaction building failed:", error);
      throw error;
    }
  }

  /**
   * Build and execute a new transaction (no MFA recovery)
   * @param params Transaction parameters
   * @param signingKey Pre-validated signing key
   * @returns Promise resolving to transaction ID
   * @private
   */
  private async buildNewTransaction(params: TransactionParams, signingKey: cs.Key): Promise<string> {
    const { fromAddress, toAddress, dustThreshold, nonce } = params;
    let selectedUtxos: Utxo[] = [];

    try {
      logger.info("Building new transaction with UTXO selection and signing");

      // Calculate transaction parameters with atomic UTXO locking
      const calculationResult = await this.calculateTransactionParameters(params);
      selectedUtxos = calculationResult.selectedUtxos;
      const { fee, change, actualAmount } = calculationResult;

      const psbt = new bc.Psbt({ network: this.network });
      this.initializePsbt(psbt);

      // Add inputs to the transaction
      for (const utxo of selectedUtxos) {
        await addInputBasedOnAddressType(psbt, utxo, fromAddress);
      }

      psbt.addOutput({
        address: toAddress,
        value: actualAmount,
      });

      // Add change output if above dust threshold
      if (change > dustThreshold) {
        psbt.addOutput({
          address: fromAddress,
          value: change,
        });
      }

      // Sign and broadcast the transaction
      const txid = await this.signAndBroadcastWithKey(psbt, signingKey, nonce);

      // If we get here, transaction was successful (we have txid)
      logger.info(`New transaction successful with txid: ${txid}`);
      return txid;
    } catch (error) {
      // Transaction failed - unlock UTXOs, so they can be used by other transactions
      if (selectedUtxos.length > 0) {
        logger.info("New transaction failed, unlocking selected UTXOs for reuse");
        UtxoManager.unlockUtxos(selectedUtxos);
      }
      throw error;
    }
  }
  /**
   * Calculate transaction parameters with fee consideration
   * Uses atomic UTXO selection and locking with enhanced dust handling
   * Now uses pre-calculated values from UTXO selection to avoid double calculation
   * @param params Transaction parameters
   * @returns Promise resolving to transaction calculation details
   */
  private async calculateTransactionParameters(params: TransactionParams): Promise<TransactionCalculation> {
    const { fromAddress, toAddress, amount, dustThreshold } = params;
    try {
      // Get current fee rate
      const currentFeeRate = await this.getCurrentFeeRate();
      // Use collectAndProcessUtxos with atomic locking - this now returns all pre-calculated values
      const { selectedUtxos, totalAmount, calculatedFee, actualAmount, change } = await this.collectAndProcessUtxos(
        fromAddress,
        toAddress,
        amount,
        currentFeeRate,
        dustThreshold,
      );

      logger.info(
        `Transaction calculation completed - Total: ${totalAmount}, Amount: ${actualAmount}, Fee: ${calculatedFee}, Change: ${change}`,
      );

      return {
        fee: calculatedFee,
        change,
        selectedUtxos,
        actualAmount,
      };
    } catch (error) {
      logger.error("Error in calculateTransactionParameters:", error);
      throw error;
    }
  }
  /**
   * Collect and process UTXOs with atomic locking
   * Now returns all pre-calculated values to avoid recalculation
   * @param fromAddress Source address
   * @param toAddress Target address
   * @param amount Target amount to send
   * @param feeRate Current fee rate
   * @param dustThreshold Dust threshold for validation
   * @returns Promise resolving to processed UTXO results with all calculated values
   */
  private async collectAndProcessUtxos(
    fromAddress: string,
    toAddress: string,
    amount: number,
    feeRate: number,
    dustThreshold: number,
  ): Promise<ProcessedUtxos> {
    try {
      // Get available UTXOs from the address
      const availableUtxos = await getUtxos(fromAddress, this.baseUrl);
      if (!availableUtxos || availableUtxos.length === 0) {
        throw new Error(`No UTXOs found for address: ${fromAddress}`);
      }
      // Filter UTXOs efficiently based on transaction requirements
      const filteredUtxos = await this.filterUtxosEfficiently(fromAddress, toAddress, availableUtxos);
      if (filteredUtxos.length === 0) {
        throw new Error("No available UTXOs found after filtering");
      }

      // Use selectAndLockOptimalUtxos for atomic selection and locking with all calculations
      return await this.selectAndLockOptimalUtxos(filteredUtxos, amount, feeRate, dustThreshold);
    } catch (error) {
      logger.error("Error in collectAndProcessUtxos:", error);
      throw error;
    }
  }
  /**
   * Select and lock optimal UTXOs with selection-first approach
   * First selects optimal UTXOs, then locks them atomically only when a valid transaction is found
   * @param availableUtxos Available UTXOs to choose from
   * @param targetAmount Target amount to send
   * @param feeRate Current fee rate
   * @param dustThreshold Dust threshold for change validation
   * @returns Promise resolving to selected and locked UTXOs with all calculated values
   */
  private async selectAndLockOptimalUtxos(
    availableUtxos: Utxo[],
    targetAmount: number,
    feeRate: number,
    dustThreshold: number,
  ): Promise<ProcessedUtxos> {
    // 🔧 OPTIMIZATION: Enhanced retry strategy with exponential backoff
    const MAX_RETRY_ATTEMPTS = 5;
    const BASE_RETRY_DELAY_MS = 50; // Base delay: 50ms
    let retryCount = 0;

    // 🔧 OPTIMIZATION: Multiple sorting strategies for better UTXO distribution
    const sortingStrategies = [
      (a: Utxo, b: Utxo) => b.value - a.value, // Largest first (default)
      (a: Utxo, b: Utxo) => a.value - b.value, // Smallest first
      () => Math.random() - 0.5, // Random order
    ];

    let currentStrategy = 0;
    let sortedUtxos = availableUtxos.sort(sortingStrategies[currentStrategy]);

    // Strategy 1: Try to find a single UTXO that covers the amount + estimated fee
    const singleUtxoFee = await estimateFee(1, feeRate);
    const singleUtxoTarget = targetAmount + singleUtxoFee;

    for (const utxo of sortedUtxos) {
      // Skip already locked UTXOs
      if (UtxoManager.isLocked(utxo.txid, utxo.vout)) {
        continue;
      }
      if (utxo.value >= singleUtxoTarget) {
        const totalAmount = utxo.value;
        const fee = singleUtxoFee;
        let actualAmount = targetAmount;
        let change = totalAmount - actualAmount - fee;
        // Handle edge case: if targetAmount >= totalAmount - fee
        if (targetAmount >= totalAmount - fee) {
          actualAmount = totalAmount - fee;
          change = 0;
          if (actualAmount < dustThreshold) {
            continue; // Try next UTXO
          }
        }
        // Handle edge case: if change < dustThreshold, add change to actualAmount
        else if (change > 0 && change < dustThreshold) {
          actualAmount += change;
          change = 0;
          logger.info(`Single UTXO: Change below dust threshold, adding to recipient amount`);
        }

        // Now try to lock this UTXO after confirming it's a valid transaction
        if (UtxoManager.lockUtxo(utxo.txid, utxo.vout)) {
          logger.info(
            `Selected and locked single UTXO: ${utxo.txid}:${utxo.vout} with value ${totalAmount}, actual amount: ${actualAmount}, change: ${change}`,
          );
          return {
            selectedUtxos: [utxo],
            totalAmount,
            calculatedFee: fee,
            actualAmount,
            change,
          };
        }
        // If lock failed, this UTXO was just locked by another transaction, continue to next
      }
    }

    // Strategy 2: Multiple UTXOs selection with retry limit
    while (retryCount < MAX_RETRY_ATTEMPTS) {
      let candidateUtxos: Utxo[] = [];
      let totalAmount = 0;
      let foundValidTransaction = false;

      for (const utxo of sortedUtxos) {
        // Skip already locked UTXOs
        if (UtxoManager.isLocked(utxo.txid, utxo.vout)) {
          continue;
        }

        candidateUtxos.push(utxo);
        totalAmount += utxo.value;

        // Calculate fee for current UTXO count
        const estimatedFee = await estimateFee(candidateUtxos.length, feeRate);
        const availableAfterFee = totalAmount - estimatedFee;

        // Check if we have enough funds
        if (availableAfterFee > 0) {
          let actualAmount = targetAmount;
          let change = totalAmount - actualAmount - estimatedFee;

          // Handle edge case: if targetAmount >= availableAfterFee
          if (targetAmount >= availableAfterFee) {
            actualAmount = availableAfterFee;
            change = 0;
            if (actualAmount < dustThreshold) {
              // Not enough even for dust threshold, continue to next UTXO
              continue;
            }
          }
          // Handle edge case: if change < dustThreshold, add change to actualAmount
          else if (change > 0 && change < dustThreshold) {
            actualAmount += change;
            change = 0;
            logger.info(`Multiple UTXOs: Change below dust threshold, adding to recipient amount`);
          }

          // Validate that we have a valid transaction
          if (actualAmount >= dustThreshold && totalAmount === actualAmount + change + estimatedFee) {
            // Now try to lock all selected UTXOs atomically
            if (UtxoManager.lockUtxos(candidateUtxos)) {
              logger.info(
                `Selected and locked ${candidateUtxos.length} UTXOs - Target: ${targetAmount}, Actual: ${actualAmount}, Total: ${totalAmount}, Fee: ${estimatedFee}, Change: ${change}`,
              );
              return {
                selectedUtxos: candidateUtxos,
                totalAmount,
                calculatedFee: estimatedFee,
                actualAmount,
                change,
              };
            } else {
              // 🔧 OPTIMIZATION: UTXOs were locked by other transactions
              foundValidTransaction = true;
              break; // Break inner loop to retry with fresh UTXO state
            }
          }
        }
      }

      // If we found a valid transaction but failed to lock, retry with different strategy
      if (foundValidTransaction) {
        retryCount++;
        if (retryCount < MAX_RETRY_ATTEMPTS) {
          // 🔧 OPTIMIZATION: Exponential backoff with jitter
          const delayMs = BASE_RETRY_DELAY_MS * Math.pow(2, retryCount - 1) + Math.random() * 50;
          logger.warn(
            `Failed to lock selected UTXOs, retrying (${retryCount}/${MAX_RETRY_ATTEMPTS}) after ${delayMs.toFixed(0)}ms delay`,
          );

          // 🔧 OPTIMIZATION: Switch sorting strategy on retry
          currentStrategy = (currentStrategy + 1) % sortingStrategies.length;
          sortedUtxos = availableUtxos.sort(sortingStrategies[currentStrategy]);
          logger.debug(`Switching to sorting strategy ${currentStrategy} for retry`);

          await new Promise((resolve) => setTimeout(resolve, delayMs));
          continue; // Retry the while loop
        }
      } else {
        // No valid transaction found with available UTXOs
        break;
      }
    }

    // 🔧 OPTIMIZATION: If we reach here, either insufficient funds or max retries exceeded
    if (retryCount >= MAX_RETRY_ATTEMPTS) {
      throw new Error(
        `Failed to select and lock UTXOs after ${MAX_RETRY_ATTEMPTS} attempts. High contention detected - please retry later.`,
      );
    }

    // Calculate total available funds for error message
    const totalAvailable = sortedUtxos
      .filter((utxo) => !UtxoManager.isLocked(utxo.txid, utxo.vout))
      .reduce((sum, utxo) => sum + utxo.value, 0);
    const estimatedFeeForError = await estimateFee(1, feeRate); // Minimum fee estimate

    throw new Error(
      `Insufficient funds! Available: ${totalAvailable}, Needed: ${targetAmount + estimatedFeeForError}, Estimated Fee: ${estimatedFeeForError}, Dust threshold: ${dustThreshold}`,
    );
  }

  /**
   * Validate transaction amount against dust threshold
   * @param amount Amount to validate
   * @param dustThreshold Minimum allowed amount
   * @throws Error if amount is below dust threshold
   */
  private validateAmount(amount: number, dustThreshold: number): void {
    if (amount < dustThreshold) {
      throw new Error(`Amount ${amount} is below dust threshold ${dustThreshold}`);
    }
  }

  /**
   * Efficiently filter UTXOs using parallel processing
   * @param fromAddress Source address to filter UTXOs
   * @param toAddress Target address to filter UTXOs
   * @param utxos Array of UTXOs to filter
   * @returns Promise resolving to filtered UTXOs
   */
  private async filterUtxosEfficiently(fromAddress: string, toAddress: string, utxos: Utxo[]): Promise<Utxo[]> {
    const utxoPromises = utxos.map(async (utxo) => {
      // Skip locked UTXOs
      if (UtxoManager.isLocked(utxo.txid, utxo.vout)) {
        return null;
      }
      try {
        const txDetails = await this.getTransactionWithCache(utxo.txid);
        return this.validateUtxo(toAddress, fromAddress, utxo, txDetails) ? utxo : null;
      } catch (error) {
        logger.warn(`Failed to validate UTXO ${utxo.txid}:${utxo.vout}:`, error);
        return null;
      }
    });

    const results = await Promise.all(utxoPromises);
    const filteredResults = results.filter((utxo): utxo is Utxo => utxo !== null);
    logger.info(`Filtered ${filteredResults.length} valid UTXOs from ${utxos.length} total UTXOs`);
    return filteredResults;
  }

  /**
   * UTXO validation - only validates true cases
   * @param userAddress The user's deposit address
   * @param vaultAddress The vault address
   * @param utxo UTXO to validate
   * @param txDetails Transaction details from blockchain API
   * @returns boolean indicating if UTXO is valid for processing
   */
  private validateUtxo(userAddress: string, vaultAddress: string, utxo: Utxo, txDetails: any): boolean {
    try {
      if (!txDetails) {
        return false;
      }
      // Case 1: Direct deposit from user
      if (txDetails.vin?.some((input: any) => input.prevout?.scriptpubkey_address === userAddress)) {
        return true;
      }

      // Case 2: Vault change transaction (from vault + has output to user)
      if (
        txDetails.vin?.some((input: any) => input.prevout?.scriptpubkey_address === vaultAddress) &&
        txDetails.vout?.some((output: any) => output.scriptpubkey_address === userAddress)
      ) {
        return true;
      }

      return false;
    } catch (error) {
      logger.error(`Error in validateUtxo for ${utxo.txid}:${utxo.vout}:`, error);
      return false;
    }
  }

  /**
   * Get transaction details with caching
   * @param txid Transaction ID
   * @returns Promise resolving to transaction details
   */
  private async getTransactionWithCache(txid: string): Promise<any> {
    if (this.txCache.has(txid)) {
      return this.txCache.get(txid);
    }

    try {
      const txDetails = await getTransactionDetails(txid, this.baseUrl);
      this.txCache.set(txid, txDetails);
      return txDetails;
    } catch (error) {
      logger.warn(`Failed to get transaction details for ${txid}:`, error);
      return null;
    }
  }

  /**
   * Sign and broadcast transaction with pre-validated signing key and MFA support
   * @param psbt PSBT instance to sign
   * @param signingKey Pre-validated signing key
   * @param nonce Nonce for MFA tracking
   * @returns Promise resolving to transaction ID
   */
  private async signAndBroadcastWithKey(psbt: bc.Psbt, signingKey: cs.Key, nonce: bigint): Promise<string> {
    try {
      // Use the already initialized MFA manager from class instance
      if (!this.mfaManager) {
        throw new Error("MFA manager not initialized - this should not happen");
      }

      // Sign transaction with MFA support
      const signedTx = await this.mfaManager.signPsbtWithMfa(psbt, signingKey, nonce);

      // Broadcast transaction
      const txid = await postTransaction(this.baseUrl, signedTx);
      logger.info(`broadcast btc transaction successful. txid: ${txid}`);

      // Update MFA status to reflect successful broadcast
      // Find the MFA attempt to get the MFA ID for status update
      const mfaAttempt = await this.mfaManager.findActiveMfaAttempt(nonce);
      if (mfaAttempt) {
        await this.mfaManager.updateMfaStatus(mfaAttempt.mfa_id, MfaStatus.BROADCAST_SUCCESS);
      }

      return txid;
    } catch (error) {
      logger.error("Error in signAndBroadcastWithKey:", error);

      // Update MFA status to reflect broadcast failure if MFA was involved
      try {
        if (this.mfaManager) {
          const mfaAttempt = await this.mfaManager.findActiveMfaAttempt(nonce);
          if (mfaAttempt) {
            await this.mfaManager.updateMfaStatus(mfaAttempt.mfa_id, MfaStatus.BROADCAST_FAILED);
          }
        }
      } catch (statusError) {
        logger.warn("Failed to update MFA status after broadcast error:", statusError);
      }

      throw error;
    }
  }

  /**
   * Resume MFA transaction flow for system crash recovery
   * @param activeMfa Active MFA attempt from database
   * @param mfaManager Initialized MFA manager
   * @param signingKey Pre-validated signing key
   * @param params Transaction parameters
   * @returns Promise resolving to transaction ID
   */
  private async resumeMfaFlow(
    activeMfa: any,
    mfaManager: MfaManager,
    signingKey: cs.Key,
    params: TransactionParams,
  ): Promise<string> {
    const { mfa_id: mfaId, status, nonce, expires_at: dbExpiresAt } = activeMfa;

    // Step 1: Check if MFA has expired based on database record
    const now = new Date();
    const expiresAt = new Date(dbExpiresAt);
    if (now > expiresAt) {
      logger.error(`MFA ${mfaId} has expired (DB: ${expiresAt.toISOString()}), ending current processing`);
      await mfaManager.updateMfaStatus(mfaId, "expired" as any);
      throw new Error(`MFA ${mfaId} has expired, will retry on next nonce polling`);
    }

    // Step 2: Check actual MFA status from CubeSigner API
    try {
      const mfaRequest = await mfaManager.getMfaRequestFromApi(mfaId);
      if (mfaRequest.receipt) {
        //mfa approved
        logger.info(`MFA ${mfaId} is approved in CubeSigner, completing transaction`);
        await mfaManager.updateMfaStatus(mfaId, "approved" as any);
        return await this.completeApprovedMfa(activeMfa, mfaManager, signingKey, mfaRequest);
      }

      // Check if MFA has expired in CubeSigner
      const cubeSignerExpiresAt = new Date(mfaRequest.expires_at * 1000);
      if (now > cubeSignerExpiresAt) {
        logger.error(`MFA ${mfaId} has expired in CubeSigner (${cubeSignerExpiresAt.toISOString()})`);
        await mfaManager.updateMfaStatus(mfaId, "expired" as any);
        throw new Error(`MFA ${mfaId} has expired in CubeSigner, will retry on next nonce polling`);
      }
    } catch (error: any) {
      // Cannot find mfaId, set it to broadcast_failed
      await mfaManager.updateMfaStatus(mfaId, "broadcast_failed" as any);
      logger.warn(`Failed to check MFA ${mfaId} status from CubeSigner: ${error.message}. Set to broadcast_failed.`);
      throw error;
    }

    // Step 3: Handle based on database status
    switch (status) {
      case "pending":
        logger.info(`Resuming pending MFA for nonce ${nonce}, MFA ID: ${mfaId}`);
        return await this.waitForApprovalAndSubmit(activeMfa, mfaManager, signingKey);

      case "approved":
        logger.info(`Resuming approved MFA for nonce ${nonce}, MFA ID: ${mfaId}`);
        return await this.completeApprovedMfa(activeMfa, mfaManager, signingKey);

      case "rejected":
      case "expired":
      case "broadcast_failed":
        logger.error(`MFA ${mfaId} has failed status ${status}, ending current processing`);
        throw new Error(`MFA ${mfaId} has failed status ${status}, will retry on next nonce polling`);

      default:
        throw new Error(`Unknown MFA status: ${status} for MFA ID: ${mfaId}`);
    }
  }

  /**
   * Complete approved MFA transaction
   * @param activeMfa Active MFA attempt from database
   * @param mfaManager MFA manager instance
   * @param signingKey Pre-validated signing key
   * @param mfaInfo Optional CubeSigner MFA info (for direct completion)
   * @returns Promise resolving to transaction ID
   */
  private async completeApprovedMfa(
    activeMfa: any,
    mfaManager: MfaManager,
    signingKey: cs.Key,
    mfaInfo?: any,
  ): Promise<string> {
    const { mfa_id: mfaId, psbtHex } = activeMfa;

    try {
      if (!psbtHex) {
        throw new Error(`No stored PSBT for MFA ${mfaId}, cannot complete signing`);
      }

      // Restore PSBT from database
      const psbt = bc.Psbt.fromHex(psbtHex);
      logger.info(`Restored PSBT for MFA ${mfaId} from stored hex`);

      let signedTx: string;

      if (mfaInfo && mfaInfo.receipt) {
        // MFA already approved with receipt - complete signature directly
        logger.info(`MFA ${mfaId} has receipt, completing signature directly`);
        signedTx = await mfaManager.completeSignatureWithReceipt(psbt, signingKey, mfaId, mfaInfo.receipt);
      } else {
        // No receipt available - wait for MFA approval
        logger.info(`MFA ${mfaId} waiting for approval`);
        const mfaReceipt = await mfaManager.waitForMfaApproval(mfaId);
        signedTx = await mfaManager.completeSignatureWithReceipt(psbt, signingKey, mfaId, mfaReceipt);
      }

      // Broadcast transaction
      const txid = await postTransaction(this.baseUrl, signedTx);
      logger.info(`MFA completion successful - broadcast BTC transaction with txid: ${txid}`);

      // Update MFA status to broadcast success
      await mfaManager.updateMfaStatus(mfaId, "broadcast_success" as any);

      return txid;
    } catch (error) {
      logger.error(`Error completing approved MFA ${mfaId}:`, error);
      await mfaManager.updateMfaStatus(mfaId, "broadcast_failed" as any);
      throw error;
    }
  }

  /**
   * Continue waiting for pending MFA approval
   * @param activeMfa Active MFA attempt from database
   * @param mfaManager MFA manager instance
   * @param signingKey Pre-validated signing key
   * @returns Promise resolving to transaction ID
   */
  private async waitForApprovalAndSubmit(activeMfa: any, mfaManager: MfaManager, signingKey: cs.Key): Promise<string> {
    const { mfa_id: mfaId, psbtHex } = activeMfa;

    try {
      if (!psbtHex) {
        throw new Error(`No stored PSBT for MFA ${mfaId}, cannot continue`);
      }

      logger.info(`Continuing to wait for MFA approval: ${mfaId}`);

      // Restore PSBT from database
      const psbt = bc.Psbt.fromHex(psbtHex);

      // Wait for MFA approval and complete signing
      const mfaReceipt = await mfaManager.waitForMfaApproval(mfaId);
      const signedTx = await mfaManager.completeSignatureWithReceipt(psbt, signingKey, mfaId, mfaReceipt);

      // Broadcast transaction
      const txid = await postTransaction(this.baseUrl, signedTx);
      logger.info(`Pending MFA completed - broadcast BTC transaction with txid: ${txid}`);

      // Update MFA status to broadcast success
      await mfaManager.updateMfaStatus(mfaId, "broadcast_success" as any);

      return txid;
    } catch (error) {
      logger.error(`Error continuing pending MFA ${mfaId}:`, error);
      await mfaManager.updateMfaStatus(mfaId, "broadcast_failed" as any);
      throw error;
    }
  }

  /**
   * Validate that stored UTXOs are still available
   * @param storedUtxos UTXOs from stored transaction data
   * @returns Promise resolving to boolean indicating availability
   */
  private async validateStoredUtxos(storedUtxos: any[]): Promise<boolean> {
    if (!storedUtxos || storedUtxos.length === 0) {
      return false;
    }

    try {
      // Check if all stored UTXOs are still unlocked
      for (const utxo of storedUtxos) {
        if (UtxoManager.isLocked(utxo.txid, utxo.vout)) {
          logger.warn(`Stored UTXO ${utxo.txid}:${utxo.vout} is now locked by another transaction`);
          return false;
        }
      }

      // Additional validation: check if UTXOs still exist on blockchain
      // This is a simplified check - in production you might want to verify against the blockchain
      logger.debug(`All ${storedUtxos.length} stored UTXOs appear to be available`);
      return true;
    } catch (error) {
      logger.error(`Error validating stored UTXOs:`, error);
      return false;
    }
  }

  /**
   * Cleanup resources and clear cache
   */
  public cleanup(): void {
    this.txCache.clear();
    // Reset MFA manager for next transaction
    this.mfaManager = null;
  }
}

/**
 * Execute a Bitcoin principal withdrawal transaction
 * Uses transaction queue to ensure sequential execution
 * @param tx Transaction details
 * @returns Promise resolving to transaction ID
 */
export async function execBtcPrincipalTransaction(tx: CrossChainTx): Promise<string> {
  return TransactionQueue.execute(async () => {
    const fromAddress = tx.fromAddress || transferConfig.FROM_ADDRESS;
    const builder = new BitcoinTransactionBuilder(getNetworkFromAddress(fromAddress), btcConfig.BITCOIN_RPC);

    try {
      return await builder.buildTransaction({
        fromAddress,
        toAddress: tx.toAddress || transferConfig.TO_ADDRESS,
        amount: Number(tx.amount),
        actualAmount: Number(tx.amount),
        dustThreshold: btcConfig.DUST_THRESHOLD,
        nonce: tx.nonce, // Pass nonce for MFA recovery
      });
    } finally {
      builder.cleanup();
    }
  });
}

/**
 * Execute a Bitcoin reward withdrawal transaction
 * Uses transaction queue to ensure sequential execution
 * @param tx Transaction details
 * @returns Promise resolving to transaction ID
 */
export async function execBtcRewardTransaction(tx: CrossChainTx): Promise<string> {
  return TransactionQueue.execute(async () => {
    const fromAddress = btcConfig.REWARD_VAULT_ADDRESS;
    const builder = new BitcoinTransactionBuilder(getNetworkFromAddress(fromAddress), btcConfig.BITCOIN_RPC);

    try {
      return await builder.buildTransaction({
        fromAddress,
        toAddress: tx.toAddress || transferConfig.TO_ADDRESS,
        amount: Number(tx.amount),
        actualAmount: Number(tx.amount),
        dustThreshold: btcConfig.DUST_THRESHOLD,
        nonce: tx.nonce, // Pass nonce for MFA recovery
      });
    } finally {
      builder.cleanup();
    }
  });
}
export { BitcoinTransactionBuilder, type TransactionParams };
