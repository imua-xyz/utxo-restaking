// transaction.ts

import * as bc from "bitcoinjs-lib";
import * as ecc from "@bitcoin-js/tiny-secp256k1-asmjs";
import {
  getNetworkFromAddress,
  estimateFee,
  type Utxo,
  signPsbtWithEndpoint,
  addInputBasedOnAddressType,
} from "../utils/sigutil";
import { getFeeRate, getUtxos, postTransaction, getTransactionDetails } from "../network/network";
import { transferConfig, cubeSignerConfig, btcConfig } from "../config/config";
import { createCubeSignerClientWithDefault } from "./csClient";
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
 * Check CubeSigner connectivity and validate signing key availability
 * This function should be called before transaction assembly to avoid wasted computation
 * @param fromAddress The address that needs to be signed
 * @returns Promise resolving to signing key if successful
 * @throws Error if CubeSigner is not accessible or signing key not found
 */
async function validateCubeSignerConnectivity(fromAddress: string): Promise<any> {
  try {
    // Create CubeSigner client
    const client = await createCubeSignerClientWithDefault(cubeSignerConfig.CUBE_SIGNER_TOKEN);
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
    logger.info(`CubeSigner connectivity validated successfully for address: ${fromAddress}`);
    return signingKey;
  } catch (error) {
    logger.error(`CubeSigner connectivity validation failed for address ${fromAddress}:`, error);
    throw new Error(`CubeSigner validation failed: ${error instanceof Error ? error.message : "Unknown error"}`);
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
   * fee calculation, and transaction signing
   * @param params Transaction parameters
   * @returns Promise resolving to transaction ID
   * @throws Error if transaction building fails
   */
  async buildTransaction(params: TransactionParams): Promise<string> {
    const { fromAddress, toAddress, dustThreshold } = params;
    let selectedUtxos: Utxo[] = [];
    let signingKey: any;

    try {
      // Validate the transaction amount
      this.validateAmount(params.amount, dustThreshold);

      // Validate cubist connection
      signingKey = await validateCubeSignerConnectivity(fromAddress);
      logger.info("CubeSigner connectivity validated, proceeding with transaction assembly");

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

      // Sign and broadcast the transaction (reuse the validated signingKey)
      const txid = await this.signAndBroadcastWithKey(psbt, signingKey);
      // If we get here, transaction was successful (we have txid)
      // Mark UTXOs as spent - they are now consumed by the blockchain
      // UtxoManager.markUtxosAsSpent(selectedUtxos);
      logger.info(`Transaction successful with txid: ${txid}`);
      return txid;
    } catch (error) {
      // Transaction failed - unlock UTXOs, so they can be used by other transactions
      if (selectedUtxos.length > 0) {
        logger.info("Transaction failed, unlocking selected UTXOs for reuse");
        UtxoManager.unlockUtxos(selectedUtxos);
      }
      logger.error("Transaction building failed:", error);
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
    // Sort UTXOs by value in descending order for efficient selection
    const sortedUtxos = availableUtxos.sort((a, b) => b.value - a.value);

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

    // Strategy 2: Multiple UTXOs selection first, then atomic locking
    let candidateUtxos: Utxo[] = [];
    let totalAmount = 0;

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
            // Some UTXOs were locked by other transactions, restart the selection process
            logger.warn("Failed to lock selected UTXOs, restarting selection process");
            candidateUtxos = [];
            totalAmount = 0;
            // Restart the loop to select new UTXOs
            continue;
          }
        }
      }
    }
    // If we reach here, insufficient funds
    const finalFee = candidateUtxos.length > 0 ? await estimateFee(candidateUtxos.length, feeRate) : 0;
    throw new Error(
      `Insufficient funds! Available: ${totalAmount}, Needed: ${targetAmount + finalFee}, Fee: ${finalFee}, Dust threshold: ${dustThreshold}`,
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
   * Sign and broadcast transaction with pre-validated signing key
   * @param psbt PSBT instance to sign
   * @param signingKey Pre-validated signing key
   * @returns Promise resolving to transaction ID
   */
  private async signAndBroadcastWithKey(psbt: bc.Psbt, signingKey: any): Promise<string> {
    try {
      // Sign transaction with the pre-validated key
      const signedTx = await signPsbtWithEndpoint(psbt, signingKey);
      // Broadcast transaction
      const txid = await postTransaction(this.baseUrl, signedTx);
      logger.info(`broadcast btc transaction successful. txid: ${txid}`);
      return txid;
    } catch (error) {
      logger.error("Error in signAndBroadcastWithKey:", error);
      throw error;
    }
  }
  /**
   * Sign and broadcast transaction (legacy method for backward compatibility)
   * @param psbt PSBT instance to sign
   * @param fromAddress Source address for signing key lookup
   * @returns Promise resolving to transaction ID
   */
  private async signAndBroadcast(psbt: bc.Psbt, fromAddress: string): Promise<string> {
    try {
      const signingKey = await validateCubeSignerConnectivity(fromAddress);

      // Sign transaction
      const signedTx = await signPsbtWithEndpoint(psbt, signingKey);

      // Broadcast transaction
      const txid = await postTransaction(this.baseUrl, signedTx);
      logger.info(`broadcast btc transaction  successful. txid: ${txid}`);

      return txid;
    } catch (error) {
      logger.error("Error in signAndBroadcast:", error);
      throw error;
    }
  }

  /**
   * Cleanup resources and clear cache
   */
  public cleanup(): void {
    this.txCache.clear();
  }

  /**
   * Execute a function with retry logic and exponential backoff
   * @param fn Function to execute
   * @param maxRetries Maximum number of retry attempts
   * @returns Promise resolving to a function result
   */
  private async executeWithRetry<T>(fn: () => Promise<T>, maxRetries: number = 3): Promise<T> {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        return await fn();
      } catch (error) {
        if (attempt === maxRetries) {
          throw error;
        }

        // Exponential backoff
        const delay = Math.pow(2, attempt) * 1000;
        await new Promise((resolve) => setTimeout(resolve, delay));

        logger.warn(`Attempt ${attempt} failed, retrying in ${delay}ms:`, error);
      }
    }
    throw new Error("Max retries exceeded");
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
      });
    } finally {
      builder.cleanup();
    }
  });
}
export { BitcoinTransactionBuilder, type TransactionParams };
