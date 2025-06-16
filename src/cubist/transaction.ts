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
 * Interface for processed UTXO results
 */
interface ProcessedUtxos {
  selectedUtxos: Utxo[];
  totalAmount: number;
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
    const { fromAddress, toAddress, amount, dustThreshold } = params;
    let selectedUtxos: Utxo[] = [];
    let actualAmount = amount;

    try {
      // Validate the transaction amount
      this.validateAmount(amount, dustThreshold);

      // Calculate transaction parameters with atomic UTXO locking
      const { fee, change, selectedUtxos, actualAmount } = await this.calculateTransactionParameters(params);


      const psbt = new bc.Psbt({ network: this.network });
      this.initializePsbt(psbt);
      // Add inputs to the transaction
      for (const utxo of selectedUtxos) {
        await addInputBasedOnAddressType(psbt, utxo, fromAddress);
      }

      // Add recipient output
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
      return await this.signAndBroadcast(psbt, fromAddress);
    } catch (error) {
      logger.error("Transaction building failed:", error);
      throw error;
    } finally {
      // Always unlock UTXOs in finally block
      if (selectedUtxos.length > 0) {
        UtxoManager.unlockUtxos(selectedUtxos);
      }
    }
  }
  /**
   * Calculate transaction parameters with fee consideration
   * Uses atomic UTXO selection and locking
   * @param params Transaction parameters
   * @returns Promise resolving to transaction calculation details
   */
  private async calculateTransactionParameters(params: TransactionParams): Promise<TransactionCalculation> {
    const { fromAddress, toAddress, amount, dustThreshold } = params;
    const currentFeeRate = await this.getCurrentFeeRate();
    // Use collectAndProcessUtxos with atomic locking
    const { selectedUtxos, totalAmount } = await this.collectAndProcessUtxos(
      fromAddress,
      toAddress,
      amount,
      currentFeeRate,
    );

    // Calculate the final fee based on selected UTXOs
    const fee = await estimateFee(selectedUtxos.length, currentFeeRate);

    //initialize actualAmount to the requested amount.
    let actualAmount = amount;
    const availableForTransfer = totalAmount - fee;
    if (amount > availableForTransfer) {
      actualAmount = availableForTransfer;
      if (actualAmount < dustThreshold) {
        UtxoManager.unlockUtxos(selectedUtxos);
        throw new Error(`Insufficient funds! After deducting fee (${fee}), remaining amount (${actualAmount}) is below dust threshold (${dustThreshold})`);
      }
    }
    const change = totalAmount - actualAmount - fee;
    if (change < 0) {
      // Unlock UTXOs before throwing error
      UtxoManager.unlockUtxos(selectedUtxos);
      throw new Error(`Calculation error! Total: ${totalAmount}, Actual: ${actualAmount}, Fee: ${fee}, Change: ${change}`);
    }
    return {
      fee,
      change,
      selectedUtxos,
      actualAmount,
    };
  }
  /**
   * Collect and process UTXOs with atomic locking
   * @param fromAddress Source address
   * @param toAddress Target address
   * @param amount Target amount to send
   * @param feeRate Current fee rate
   * @returns Promise resolving to processed UTXO results
   */
  private async collectAndProcessUtxos(
    fromAddress: string,
    toAddress: string,
    amount: number,
    feeRate: number,
  ): Promise<ProcessedUtxos> {
    // Get available UTXOs
    const utxos = await getUtxos(fromAddress, this.baseUrl);
    const filteredUtxos = await this.filterUtxosEfficiently(fromAddress, toAddress, utxos);
    if (filteredUtxos.length === 0) {
      throw new Error("No available UTXOs found");
    }

    // Use selectAndLockOptimalUtxos for atomic selection and locking
    return await this.selectAndLockOptimalUtxos(filteredUtxos, amount, feeRate);
  }
  /**
   * Select and lock optimal UTXOs atomically to prevent race conditions
   * @param availableUtxos Available UTXOs to choose from
   * @param targetAmount Target amount to send
   * @param feeRate Current fee rate
   * @returns Promise resolving to selected and locked UTXOs
   */
  private async selectAndLockOptimalUtxos(
    availableUtxos: Utxo[],
    targetAmount: number,
    feeRate: number,
  ): Promise<ProcessedUtxos> {
    // Sort UTXOs by value in descending order for efficient selection
    const sortedUtxos = availableUtxos.sort((a, b) => b.value - a.value);

    // Strategy 1: Try to find a single UTXO that covers the amount + estimated fee
    const singleUtxoFee = await estimateFee(1, feeRate);
    const singleUtxoTarget = targetAmount + singleUtxoFee;

    for (const utxo of sortedUtxos) {
      if (utxo.value >= singleUtxoTarget) {
        // Try to lock this single UTXO
        if (UtxoManager.lockUtxo(utxo.txid, utxo.vout)) {
          return {
            selectedUtxos: [utxo],
            totalAmount: utxo.value,
          };
        }
        // If lock failed, continue to next UTXO
      }
    }

    // Strategy 2: Multiple UTXOs with atomic locking
    let selectedUtxos: Utxo[] = [];
    let totalAmount = 0;
    let lockedUtxos: Utxo[] = []; // Track locked UTXOs for rollback
    try {
      for (const utxo of sortedUtxos) {
        // Try to lock UTXO before adding to selection
        if (!UtxoManager.lockUtxo(utxo.txid, utxo.vout)) {
          continue; // Skip if already locked
        }
        lockedUtxos.push(utxo);
        selectedUtxos.push(utxo);
        totalAmount += utxo.value;

        const estimatedFee = await estimateFee(selectedUtxos.length, feeRate);
        const neededAmount = targetAmount + estimatedFee;
        const remainingAmount = totalAmount - neededAmount;

        if (remainingAmount >= 0) {
          logger.info(
            `Transfer targetAmount: ${targetAmount}, totalAmount: ${totalAmount}, remainingAmount: ${remainingAmount}.
            Estimated fee for ${selectedUtxos.length} UTXOs: ${estimatedFee},
          `,
          );
          // Success - we have enough funds
          return {
            selectedUtxos,
            totalAmount,
          };
        }
      }
      // If we reach here, insufficient funds
      throw new Error(
        `Insufficient funds! Available: ${totalAmount}, Estimated fee for ${selectedUtxos.length} and feeRate: ${feeRate}.
        needed: ${targetAmount + (await estimateFee(selectedUtxos.length, feeRate))}`,
      );
    } catch (error) {
      // Rollback: unlock all locked UTXOs on failure
      UtxoManager.unlockUtxos(lockedUtxos);
      throw error;
    }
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
    return results.filter((utxo): utxo is Utxo => utxo !== null);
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
    } catch {
      logger.error(`Error in validateUtxo for ${utxo.txid}:${utxo.vout}`);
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
   * Sign and broadcast transaction
   * @param psbt PSBT instance to sign
   * @param fromAddress Source address for signing key lookup
   * @returns Promise resolving to transaction ID
   */
  private async signAndBroadcast(psbt: bc.Psbt, fromAddress: string): Promise<string> {
    // Create CubeSigner client
    const client = await createCubeSignerClientWithDefault(cubeSignerConfig.CUBE_SIGNER_TOKEN);
    if (!client) {
      throw new Error("Failed to create CubeSigner client");
    }

    // Get signing key
    const keys = await client.sessionKeys();
    const signingKey = keys.find((key) => key.materialId === fromAddress);
    if (!signingKey) {
      throw new Error(`No signing key found for address ${fromAddress}`);
    }

    // Sign transaction
    const signedTx = await signPsbtWithEndpoint(psbt, signingKey);

    // Broadcast transaction
    const txid = await postTransaction(this.baseUrl, signedTx);
    logger.info(`broadcast btc transaction  successful. txid: ${txid}`);

    return txid;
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
        actualAmount:Number(tx.amount),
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
        actualAmount:Number(tx.amount),

        dustThreshold: btcConfig.DUST_THRESHOLD,
      });
    } finally {
      builder.cleanup();
    }
  });
}
export { BitcoinTransactionBuilder, type TransactionParams };
