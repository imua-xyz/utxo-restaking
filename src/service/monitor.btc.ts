import { btcConfig, imuaChainConfig } from "../config/config";
import { createLogger } from "../utils/logger";
import { setGlobalLogger } from "../utils/proxyLogger";
import { getNewerConfirmedTxs, getBlockHeight, getTransactionStatus } from "../network/network";
import { DBHelper } from "../utils/dbhelper";
import { ClientChain, ClientChainId, CrossChainTx } from "../types/crossChainTxTypes";
import { BigNumber } from "bignumber.js";
import { ethers } from "ethers";
import utxoGatewayABI from "../abi/utxogateway.json";
import { bech32 } from "bech32";

/**
 * Interface for parsed OP_RETURN data from Bitcoin transactions
 */
interface OpReturnData {
  imuachainAddressHex: string;
  validatorAddress: string; // Validator address, empty string if invalid or missing
}
/**
 * Service for monitoring Bitcoin transactions
 * This class handles the monitoring of incoming Bitcoin transactions for a specific address,
 * processes them, and stores relevant cross-chain transaction information.
 */
export class MonitorBtcSrv {
  private timer: NodeJS.Timeout | null = null;
  private isMonitoringActive = true;
  private processedTxs: Set<string> = new Set<string>();
  private logger: ReturnType<typeof createLogger>;
  private readonly MIN_CONFIRMATIONS = btcConfig.MIN_CONFIRMATIONS;
  private readonly MIN_AMOUNT = 10000; // 0.0001 BTC, in satoshi with 8 decimals
  private readonly imuaProvider: ethers.JsonRpcProvider;
  private utxoGateway: ethers.Contract;
  private startFromNonce: bigint | null = null;
  private startFromTxId: string | null = null;
  private readonly allowImuaRpcSync = imuaChainConfig.IS_IMUA_RPC_AVAILABLE;
  private isImuaRpcAvailable = this.allowImuaRpcSync;

  /**
   * Constructor for MonitorBtcSrv
   * @param timeoutSecond - Timeout in seconds for the monitoring process
   * @param errInterval - Interval to wait after an error occurs (in milliseconds)
   * @param okInterval - Interval between successful monitoring cycles (in milliseconds)
   */
  constructor(
    private readonly timeoutSecond: number,
    private errInterval: number,
    private okInterval: number,
  ) {
    this.logger = createLogger({
      serviceName: "btcsrv",
      logDir: "logs/btcsrv",
      level: "info",
    });
    setGlobalLogger(this.logger);
    try {
      this.validateConfig();
    } catch (error) {
      this.logger.error("Failed to validate Bitcoin configuration:", error);
      throw error; // Re-throw to prevent service from starting
    }

    this.imuaProvider = new ethers.JsonRpcProvider(imuaChainConfig.IMUA_RPC);
    this.utxoGateway = new ethers.Contract(imuaChainConfig.CONTRACT_ADDRESS, utxoGatewayABI, this.imuaProvider);

    this.setupSignalHandlers();
  }

  /**
   * Validates the Bitcoin configuration
   * @private
   * @throws {Error} If any required configuration is missing or invalid
   */
  private validateConfig(): void {
    if (!btcConfig.BITCOIN_RPC) {
      throw new Error("Bitcoin RPC URL is not configured");
    }
    if (!btcConfig.VAULT_ADDRESS) {
      throw new Error("Bitcoin vault address is not configured");
    }
    if (btcConfig.MIN_CONFIRMATIONS < 1) {
      throw new Error("Minimum confirmations must be at least 1");
    }
    // TODO: validate vault address correct format

    // Validate RPC URL format
    try {
      new URL(btcConfig.BITCOIN_RPC);
    } catch (error) {
      throw new Error("Invalid Bitcoin RPC URL format");
    }

    // Validate IMUA RPC URL format
    try {
      new URL(imuaChainConfig.IMUA_RPC);
    } catch (error) {
      throw new Error("Invalid IMUA RPC URL format");
    }
    this.logger.info("Bitcoin configuration validated successfully", {
      rpcUrl: btcConfig.BITCOIN_RPC,
      IMUA_RPC: imuaChainConfig.IMUA_RPC,
      vaultAddress: btcConfig.VAULT_ADDRESS,
      minConfirmations: btcConfig.MIN_CONFIRMATIONS,
    });
  }

  /**
   * Sets up signal handlers for graceful shutdown
   * @private
   * @returns {void}
   */
  private setupSignalHandlers(): void {
    const signals = ["SIGINT", "SIGTERM", "SIGQUIT"];
    signals.forEach((signal) => {
      process.on(signal, () => {
        this.logger.info(`Received ${signal}. Gracefully shutting down.`);
        this.stop();
      });
    });

    process.on("uncaughtException", (error) => {
      this.logger.error("Uncaught Exception:", error);
      this.stop();
    });

    // Handle unhandled promise rejections
    process.on("unhandledRejection", (reason, promise) => {
      this.logger.error("Unhandled Rejection at:", promise, "reason:", reason);
      this.stop();
    });
  }

  /**
   * Handles promise settlement results and logs only errors
   * @param result - The settlement result from Promise.allSettled
   * @param errorMessage - Custom error message prefix to use in logs
   * @param metadata - Optional additional metadata to include in error logs
   */
  private handlePromiseSettlement(
    result: PromiseSettledResult<any>,
    errorMessage: string,
    metadata: Record<string, any> = {},
  ): void {
    if (result.status === "rejected") {
      const error = result.reason;
      this.logger.error(errorMessage, {
        ...metadata,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
    }
  }

  /**
   * Attempts to read the current IMUA contract state.
   * @private
   */
  private async fetchContractState(): Promise<{ nonce: bigint; txId: string | null }> {
    const nonce = await this.utxoGateway.inboundNonce(ClientChainId[ClientChain.BTC]);
    let txId: string | null = null;

    if (nonce > 0n) {
      const txIdBytes = await this.utxoGateway.nonceToClientTxId(ClientChainId[ClientChain.BTC], nonce);
      if (txIdBytes.length === 0) {
        throw new Error(`No client tx id found for nonce ${nonce}`);
      }
      txId = ethers.hexlify(txIdBytes).slice(2);
    }

    return { nonce, txId };
  }

  /**
   * Handles IMUA RPC availability transitions.
   * @private
   */
  private handleImuaRpcStatusChange(isAvailable: boolean, error?: unknown): void {
    if (this.isImuaRpcAvailable === isAvailable) {
      if (!isAvailable && error) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.debug("IMUA RPC still unavailable", { error: message });
      }
      return;
    }

    this.isImuaRpcAvailable = isAvailable;
    if (isAvailable) {
      this.logger.info("IMUA RPC connection restored. Resuming contract synchronized mode.");
    } else {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn("IMUA RPC unavailable. Running BTC monitor in degraded mode (local state only).", {
        error: message,
      });
    }
  }

  /**
   * Sets monitoring start state based on local database when IMUA RPC cannot be used.
   * @private
   */
  private async setStateFromLocal(localMaxNonce: bigint | null, reason: string): Promise<void> {
    if (localMaxNonce === null) {
      this.startFromNonce = 0n;
      this.startFromTxId = null;
      this.logger.info(`${reason} Starting from nonce 0 until IMUA RPC becomes available.`);
      return;
    }

    this.startFromNonce = localMaxNonce;
    this.startFromTxId = await this.getClientTxIdByNonce(ClientChain.BTC, localMaxNonce);
    this.logger.info(`${reason} Using local state: nonce ${localMaxNonce.toString()}.`);
  }
  /**
   * Stops the MonitorBtcSrv.
   * @public
   */
  public stop(): void {
    this.isMonitoringActive = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    // Close database connection pool gracefully
    const closeDatabasePool = async () => {
      try {
        await DBHelper.close();
      } catch (error) {
        this.logger.error("Error closing database pool:", error);
      }
    };

    // Execute cleanup tasks in sequence
    Promise.resolve()
      .then(closeDatabasePool)
      .then(() => {
        this.logger.info("BTC Monitor stopped successfully");
      })
      .catch((error) => {
        this.logger.error("Error during shutdown:", error);
      })
      .finally(() => {
        // Wait for logs flush before exit
        setTimeout(() => process.exit(0), 6000);
      });
  }

  /**
   * Start the monitoring service
   * @param errInterval - Optional: new error interval (in milliseconds)
   * @param okInterval - Optional: new OK interval (in milliseconds)
   * @public
   */
  public start(errInterval?: number, okInterval?: number): void {
    this.logger.info("Starting btcMonitoring service...");
    if (errInterval) this.errInterval = errInterval;
    if (okInterval) this.okInterval = okInterval;
    this.runMonitoring().catch((error) => {
      this.logger.error("❌ Error in runMonitoring loop:", {
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
    });
    this.logger.info("✅ MonitorBtcSrv initialized and monitoring loop started");
  }

  /**
   * Main monitoring loop
   * This method sets up a timeout timer, performs the monitoring operation,
   * and schedules the next monitoring run. It also handles stopping the monitoring process
   * if the isMonitoringActive flag is set to false.
   * @private
   * @returns {Promise<void>}
   */
  private async runMonitoring(): Promise<void> {
    try {
      if (this.timer) {
        clearTimeout(this.timer);
        this.timer = null;
      } else {
        this.logger.info("🔄 MonitorBtcSrv runMonitoring loop active - watching for transactions");
      }

      // Set up a timeout timer to prevent the process from hanging indefinitely
      this.timer = setTimeout(() => {
        this.logger.error("Process timeout, stopping monitoring...");
        this.isMonitoringActive = false; // Set flag to stop monitoring
      }, this.timeoutSecond * 1000);

      // Check if monitoring is active
      if (!this.isMonitoringActive) {
        this.logger.info("Monitoring has been stopped.");
        return;
      }

      // Initialize state before each monitoring round
      await this.init();

      // Perform monitoring operation
      await this.monitorTransactions(btcConfig.VAULT_ADDRESS);

      // After the operation is complete, clear the timeout timer
      if (this.timer) {
        clearTimeout(this.timer);
        this.timer = null;
      }

      // Schedule the next monitoring run
      setTimeout(() => this.runMonitoring(), this.okInterval);
    } catch (ex) {
      this.logger.error("Error in runMonitoring:", { error: ex });
      // Retry after error interval
      setTimeout(() => this.runMonitoring(), this.errInterval);
    }
  }

  /**
   * Monitors and processes both deposit and withdraw transactions concurrently for a given address.
   *
   * This method performs two main tasks in parallel:
   * 1. Processes deposit transactions for the specified address.
   * 2. Processes all pending withdraw transactions.
   *
   * Both processes are executed independently, and the failure of one does not affect the other.
   *
   * @private
   * @async
   * @param {string} address - The Bitcoin address to monitor for deposits.
   * @returns {Promise<void>}
   */
  private async monitorTransactions(address: string): Promise<void> {
    try {
      const [depositResult, withdrawResult] = await Promise.allSettled([
        this.processDepositTransactions(),
        this.processWithdrawTransactions(),
      ]);
      // Handle deposit and withdraw results using the helper function
      this.handlePromiseSettlement(depositResult, `Error processing deposit transactions for address ${address}:`, {
        address,
      });

      this.handlePromiseSettlement(withdrawResult, "Error processing withdraw transactions:", { address });
    } catch (error) {
      // This catch block will only execute if there's an error in the Promise.allSettled itself,
      // which is highly unlikely but included for completeness
      this.logger.error(`Unexpected error in monitorTransactions for address ${address}:`, { error });
    }
  }

  /**
   * Validates if a string is a valid validator address (bech32 format with 'im' prefix)
   * @private
   * @param {string} address - The address to validate
   * @returns {boolean} True if valid validator address
   */
  private isValidValidatorAddress(address: string): boolean {
    try {
      const { prefix, words } = bech32.decode(address);
      return prefix === "im" && words.length > 0;
    } catch {
      return false;
    }
  }
  /**
   * Processes transactions for a given Bitcoin address, identifying and saving valid cross-chain transactions.
   * This method filters out transactions based on the following criteria:
   * - Transactions with fewer confirmations than MIN_CONFIRMATIONS
   * - Transactions where the input is from the vault address itself
   * - Transactions with an amount less than MIN_AMOUNT
   *
   * @private
   * @returns {Promise<void>}
   * @throws Will log an error if there's an issue processing the transactions.
   */
  private async processDepositTransactions(): Promise<void> {
    try {
      // Get all transactions
      const transactions = await getNewerConfirmedTxs(
        btcConfig.VAULT_ADDRESS,
        btcConfig.BITCOIN_RPC,
        this.startFromTxId || undefined,
      );
      const currentHeight = await getBlockHeight(btcConfig.BITCOIN_RPC);
      this.logger.info(
        `block height tip: ${currentHeight}. Retrieved ${transactions.length} transactions for processing`,
      );

      // First filter confirmed transactions with minimum confirmations
      const safelyFinalizedTxs = transactions.filter(
        (tx) =>
          tx.status.block_height <= currentHeight &&
          currentHeight - tx.status.block_height + 1 >= this.MIN_CONFIRMATIONS,
      );

      // Exit if no transactions with enough confirmations
      if (safelyFinalizedTxs.length === 0) {
        this.logger.info("No transactions with enough confirmations found");
        return;
      }

      // Sort by block height and tx index
      safelyFinalizedTxs.sort((a, b) => {
        if (a.status.block_height !== b.status.block_height) {
          return a.status.block_height - b.status.block_height;
        }
        return a.status.txIndex - b.status.txIndex;
      });

      let nextNonce = BigInt(this.startFromNonce || 0) + BigInt(1);
      for (const tx of safelyFinalizedTxs) {
        // Validate transaction and parse OP_RETURN data in one step
        const opReturnData = this.isValidDepositTransaction(tx);
        if (!opReturnData) {
          this.logger.debug(`Invalid deposit transaction: ${tx.txid}`);
          continue;
        }

        const vaultOutput = tx.vout.find((output: any) => output.scriptpubkey_address === btcConfig.VAULT_ADDRESS);
        const vout = tx.vout.indexOf(vaultOutput);
        const txTag = `${tx.txid.toLowerCase()}-${vout}`;

        // Skip if already processed
        if (this.processedTxs.has(txTag)) {
          continue;
        }

        this.logger.info(
          `Processing deposit transaction ${tx.txid} with nonce ${nextNonce} ` +
            `(block ${tx.status.block_height}, index ${tx.status.txIndex})` +
            `${opReturnData.validatorAddress ? `, validator: ${opReturnData.validatorAddress}` : ""}`,
        );

        const crossChainTx: CrossChainTx = {
          nonce: nextNonce,
          txId: "0x" + tx.txid,
          vout: vout,
          fromChain: ClientChain.BTC,
          toChain: ClientChain.IMUA,
          fromAddress: tx.vin[0].prevout.scriptpubkey_address,
          toAddress: opReturnData.imuachainAddressHex, // Use parsed address from validation
          vaultAddress: btcConfig.VAULT_ADDRESS,
          amount: vaultOutput.value,
          fee: tx.fee,
          txTime: new Date(tx.status.block_time * 1000),
          status: "pending",
          validatorAddress: opReturnData.validatorAddress || "", // Include validator address
        };

        await this.saveCrossChainTx(crossChainTx);
        this.processedTxs.add(txTag);

        nextNonce++;
      }
    } catch (error: any) {
      this.logger.error(`Error processing transactions for address ${btcConfig.VAULT_ADDRESS}:`, {
        error: error instanceof Error ? { message: error.message, stack: error.stack } : { message: String(error) },
      });
    }
  }

  /**
   * The Process withdraws transactions in batches.
   *
   * This method performs the following steps:
   * 1. Retrieves all non-success transaction IDs.
   * 2. Processes transactions in batches.
   * 3. Updates the database for confirmed transactions.
   *
   * @private
   * @returns {Promise<void>}
   */
  private async processWithdrawTransactions(): Promise<void> {
    try {
      // Step 1: Get all non-success transaction IDs
      const txIds = await this.getWithdrawTransactions();

      // Define batch size
      const BATCH_SIZE = 50; // Adjust this value based on your system's capacity

      // Process transactions in batches
      for (let i = 0; i < txIds.length; i += BATCH_SIZE) {
        const batch = txIds.slice(i, i + BATCH_SIZE);
        await this.processTransactionsBatch(batch);
      }
    } catch (error) {
      this.logger.error("Error in processWithdrawTransactions:", {
        error: error instanceof Error ? { message: error.message, stack: error.stack } : { message: String(error) },
      });
    }
  }

  /**
   * Retrieves the transaction IDs of all withdraw transactions that are not in 'success' status.
   * This method queries the database for all Bitcoin withdrawal transactions
   * that have a status other than 'success'. It's useful for identifying
   * transactions that may need further processing or attention.
   * @private
   * @async
   * @returns {Promise<string[]>} A promise that resolves to an array of transaction IDs.
   * @throws {Error} If there's an error querying the database.
   */
  private async getWithdrawTransactions(): Promise<string[]> {
    try {
      const results = await DBHelper.queryMysql(
        "SELECT tx_id FROM" + " t_withdraw_btc_txs WHERE status != 'success'",
        [],
      );
      return results
        .map((row: any) => row.tx_id)
        .filter((txId: string) => {
          return txId && txId.trim().length > 0;
        });
    } catch (error) {
      this.logger.error("Error getting non-success transactions:", { error });
      return [];
    }
  }

  /**
   * Process a batch of withdraw transactions.
   *
   * @private
   * @param {string[]} txIds - Array of transaction IDs to process
   * @returns {Promise<void>}
   */
  private async processTransactionsBatch(txIds: string[]): Promise<void> {
    try {
      // Step 2: Get status for transactions in batch
      const transactionStatuses = await Promise.all(
        txIds.map(async (txId) => {
          const status = await getTransactionStatus(txId, btcConfig.BITCOIN_RPC);
          return { txId, ...status };
        }),
      );

      // Step 3: Prepare updates for confirmed transactions
      const updates = transactionStatuses
        .filter(({ confirmed }) => confirmed)
        .map(({ txId, block_time, block_height }) => ({
          txId,
          status: "success",
          txTime: new Date(block_time * 1000),
          blockHeight: block_height,
        }));

      // Step 4: Batch update database for confirmed transactions
      if (updates.length > 0) {
        await this.batchUpdateWithdrawTransactions(updates);
        updates.forEach(({ txId, txTime, blockHeight }) => {
          this.logger.info(`Updated transaction ${txId}: status=success, time=${txTime}, height=${blockHeight}`);
        });
      }

      // Log unconfirmed transactions
      const unconfirmed = transactionStatuses.filter(({ confirmed }) => !confirmed);
      unconfirmed.forEach(({ txId }) => {
        this.logger.debug(`Transaction ${txId} not yet confirmed`);
      });
    } catch (error) {
      this.logger.error("Error processing transaction batch:", { error });
    }
  }

  /**

   * Save cross-chain transaction to the database
   * This method inserts a new cross-chain transaction record into the database.
   * @private
   * @param {CrossChainTx} tx - The cross-chain transaction object to be saved
   * @returns {Promise<void>}
   */
  private async saveCrossChainTx(tx: CrossChainTx): Promise<void> {
    try {
      await DBHelper.queryMysql(
        "INSERT INTO t_deposit_btc_txs (nonce, tx_id, vout, from_chain," +
          " to_chain, from_address, to_address,vault_address, amount, fee," +
          " tx_time, status, validator_address) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
          tx.nonce,
          tx.txId,
          tx.vout,
          tx.fromChain,
          tx.toChain,
          tx.fromAddress,
          tx.toAddress,
          btcConfig.VAULT_ADDRESS,
          tx.amount,
          tx.fee,
          tx.txTime,
          tx.status,
          tx.validatorAddress, // Save validator address or null if empty
        ],
      );
    } catch (error) {
      this.logger.error(`Error saving cross-chain transaction ${tx.txId} to database:`, { error });
    }
  }

  /**
   * Performs a batch update of withdraw transactions in the database.
   *
   * This method constructs a single SQL query to update multiple transactions
   * in one database operation, which is generally more efficient than
   * individual updates.
   *
   * @param {Array<{txId: string, status: string, txTime: number}>} updates - An array of objects containing the transaction updates.
   * @param {string} updates[].txId - The unique identifier of the transaction.
   * @param {string} updates[].status - The new status of the transaction.
   * @param {Date} updates[].txTime - The new timestamp of the transaction.
   * @returns {Promise<number>} A promise that resolves to the number of rows affected by the update.
   * @throws {Error} If there's an error during the database operation.
   */
  private async batchUpdateWithdrawTransactions(
    updates: Array<{ txId: string; status: string; txTime: Date }>,
  ): Promise<number> {
    if (updates.length === 0) return 0;

    const sql = `
    UPDATE t_withdraw_btc_txs
    SET status = CASE tx_id ${updates.map(() => "WHEN ? THEN ?").join(" ")} ELSE status END,
        tx_time = CASE tx_id ${updates.map(() => "WHEN ? THEN ?").join(" ")} ELSE tx_time END
    WHERE tx_id IN (${updates.map(() => "?").join(",")})
  `;

    const params = [
      ...updates.flatMap((u) => [u.txId, u.status]),
      ...updates.flatMap((u) => [u.txId, u.txTime]),
      ...updates.map((u) => u.txId),
    ];

    try {
      const result = await DBHelper.queryMysql(sql, params);
      const affectedRows = result.affectedRows || 0;
      this.logger.info(`Successfully updated ${affectedRows} transactions`);
      return affectedRows;
    } catch (error) {
      this.logger.error(`Error batch updating transactions:`, { error });
      throw error;
    }
  }

  /**
   * Initialize the class by loading processed transactions
   * @private
   */
  private async init(): Promise<void> {
    try {
      const localMaxNonce = await this.getMaxNonce();

      if (!this.allowImuaRpcSync) {
        this.handleImuaRpcStatusChange(false, "IMUA RPC disabled via configuration.");
        await this.setStateFromLocal(localMaxNonce, "IMUA RPC disabled via configuration.");
        return;
      }

      try {
        const { nonce: contractNonce, txId: contractTxId } = await this.fetchContractState();
        this.handleImuaRpcStatusChange(true);

        if (localMaxNonce === null) {
          this.startFromNonce = contractNonce;
          this.startFromTxId = contractTxId;
          this.logger.info(`Starting from contract state: nonce ${contractNonce}`);
          return;
        }

        if (localMaxNonce > contractNonce) {
          this.startFromNonce = localMaxNonce;
          this.startFromTxId = await this.getClientTxIdByNonce(ClientChain.BTC, localMaxNonce);
          this.logger.info(`Starting from local state: nonce ${localMaxNonce}`);
        } else {
          this.startFromNonce = contractNonce;
          this.startFromTxId = contractTxId;
          this.logger.info(`Starting from contract state: nonce ${contractNonce}`);
        }
      } catch (contractError) {
        this.handleImuaRpcStatusChange(false, contractError);
        await this.setStateFromLocal(localMaxNonce, "IMUA RPC unavailable. Falling back to local state.");
      }
    } catch (error) {
      this.logger.error("Error in initializing btcMonitor:", {
        error: error instanceof Error ? { message: error.message, stack: error.stack } : { message: String(error) },
      });
      throw error;
    }
  }

  /**
   * Retrieves the maximum nonce value from deposit XRP transactions
   * @private
   * @returns {Promise<bigint | null>} The maximum nonce value as BigInt, or null if not found or on error
   * @throws {Error} When a database query fails
   */
  private async getMaxNonce(): Promise<bigint | null> {
    try {
      const results = await DBHelper.queryMysql("SELECT MAX(nonce) as max_nonce FROM t_deposit_btc_txs");
      return results[0]?.max_nonce ? BigInt(results[0].max_nonce) : null;
    } catch (error) {
      this.logger.error("Error getting max stake nonce:", { error });
      return null;
    }
  }

  /**
   * Retrieves the transaction ID for a given client chain and nonce from deposit XRP transactions
   * @private
   * @param {ClientChain} clientChain - The client chain identifier
   * @param {bigint} nonce - The nonce value to search for
   * @returns {Promise<string | null>} The transaction ID if found, null otherwise or on error
   * @throws {Error} When a database query fails
   */
  private async getClientTxIdByNonce(clientChain: ClientChain, nonce: bigint): Promise<string | null> {
    try {
      const results = await DBHelper.queryMysql(
        "SELECT tx_id FROM t_deposit_btc_txs WHERE from_chain = ? AND nonce = ?",
        [clientChain, nonce],
      );
      return results[0]?.tx_id.slice(2) || null; //remove 0x
    } catch (error) {
      this.logger.error("Error getting client tx id by nonce:", { error });
      return null;
    }
  }

  /**
   * Updates the status and transaction time of a withdrawal transaction.
   * This method updates the status and transaction time in the database
   * for a given Bitcoin withdrawal transaction ID.
   * @private
   * @async
   * @param {string} txId - The transaction ID to update.
   * @param {string} status - The new status of the transaction.
   * @param {number} txTime - The transaction time as a Unix timestamp.
   * @returns {Promise<boolean>} A promise that resolves to true if the update was successful, false otherwise.
   * @throws {Error} If there's an error updating the database.
   */
  private async updateWithdrawTransaction(txId: string, status: string, txTime: number): Promise<boolean> {
    try {
      const result = await DBHelper.queryMysql(
        "UPDATE t_withdraw_btc_txs SET status = ?, tx_time = ? WHERE tx_id = ?",
        [status, txTime, txId],
      );

      if (result.affectedRows > 0) {
        this.logger.info(`Successfully updated transaction ${txId} with status ${status} and time ${txTime}`);
        return true;
      } else {
        this.logger.warn(`No transaction found with ID ${txId}`);
        return false;
      }
    } catch (error) {
      this.logger.error(`Error updating transaction ${txId}:`, { error });
      throw error;
    }
  }

  /**
   * Validates a Bitcoin deposit transaction and extracts OP_RETURN data
   * @private
   * @param {any} tx - The Bitcoin transaction to validate
   * @returns {OpReturnData | null} Parsed OP_RETURN data if valid, null if invalid
   */
  private isValidDepositTransaction(tx: any): OpReturnData | null {
    // Skip if not confirmed or not enough confirmations
    if (!tx.status.confirmed || !tx.status.block_height) {
      return null;
    }

    // Check if it's from vault (should not be)
    const isFromVault = tx.vin.some((input: any) => input.prevout.scriptpubkey_address === btcConfig.VAULT_ADDRESS);
    if (isFromVault) {
      return null;
    }

    // Check if there's exactly one output to vault with minimum amount
    const vaultOutputs = tx.vout.filter(
      (output: any) => output.scriptpubkey_address === btcConfig.VAULT_ADDRESS && output.value >= this.MIN_AMOUNT,
    );
    if (vaultOutputs.length !== 1) {
      this.logger.debug(`Invalid number of vault outputs in tx ${tx.txid}: ${vaultOutputs.length}`);
      return null;
    }

    // Check if there's exactly one OP_RETURN output
    const opReturnOutputs = tx.vout.filter((output: any) => output.scriptpubkey_type === "op_return");
    if (opReturnOutputs.length !== 1) {
      this.logger.debug(`Invalid number of OP_RETURN outputs in tx ${tx.txid}: ${opReturnOutputs.length}`);
      return null;
    }

    const opReturnOutput = opReturnOutputs[0];

    // Parse OP_RETURN data inline (includes ethers.isAddress validation)
    const opReturnData = this.parseOpReturnDataInline(opReturnOutput.scriptpubkey, tx.txid);
    if (!opReturnData) {
      return null;
    }

    // Log validator address if present
    if (opReturnData.validatorAddress) {
      this.logger.debug(`Transaction ${tx.txid} includes validator address: ${opReturnData.validatorAddress}`);
    }

    return opReturnData;
  }

  /**
   * Parse and validate OP_RETURN data from Bitcoin transaction output (inline version)
   * Compatible with both formats:
   * 1. Original format: 6a14{20 bytes imuachain} (only imua address)
   * 2. Extended format: 6a3d{20 bytes imuachain}{41 bytes validator} (imua + validator addresses)
   *
   * @private
   * @param {string} scriptPubKey - The scriptPubKey from OP_RETURN output
   * @param {string} [txid] - Optional transaction ID for logging
   * @returns {OpReturnData | null} Parsed OP_RETURN data or null if invalid
   */
  private parseOpReturnDataInline(scriptPubKey: string, txid?: string): OpReturnData | null {
    // Check if it starts with OP_RETURN prefix
    if (!scriptPubKey.startsWith("6a")) {
      if (txid) {
        this.logger.debug(
          `Invalid OP_RETURN prefix in tx ${txid}. Expected transaction format: OP_RETURN with IMUA address (20 bytes) or IMUA address + validator address (61 bytes total).`,
        );
      }
      return null;
    }
    // Extract length byte and data
    if (scriptPubKey.length < 6) {
      if (txid) {
        this.logger.debug(
          `OP_RETURN too short in tx ${txid}. Minimum required: 6 characters (OP_RETURN + length + data).`,
        );
      }
      return null;
    }
    const lengthHex = scriptPubKey.slice(2, 4);
    const length = parseInt(lengthHex, 16);
    const hexOpReturnData = scriptPubKey.slice(4);
    // Validate data length matches declared length
    if (hexOpReturnData.length !== length * 2) {
      if (txid) {
        this.logger.debug(
          `OP_RETURN data length mismatch in tx ${txid}: expected ${length * 2}, got ${hexOpReturnData.length}. Ensure the OP_RETURN data matches the declared length.`,
        );
      }
      return null;
    }
    // Handle different formats based on data length
    if (length === 20) {
      // Original format: only IMUA address (20 bytes)
      const imuachainAddressHex = ("0x" + hexOpReturnData).toLowerCase();
      // Validate IMUA address format using ethers.isAddress
      if (!ethers.isAddress(imuachainAddressHex)) {
        if (txid) {
          this.logger.debug(
            `Invalid IMUA address format in tx ${txid}: ${imuachainAddressHex}. Expected valid Ethereum address format (0x + 40 hex characters).`,
          );
        }
        return null;
      }
      return {
        imuachainAddressHex,
        validatorAddress: "", // Empty string when no validator address
      };
    } else if (length === 61) {
      // Extended format: IMUA address (20 bytes) + validator address (41 bytes)
      const imuachainAddressHex = ("0x" + hexOpReturnData.slice(0, 40)).toLowerCase();
      // Validate IMUA address format using ethers.isAddress
      if (!ethers.isAddress(imuachainAddressHex)) {
        if (txid) {
          this.logger.debug(
            `Invalid IMUA address format in tx ${txid}: ${imuachainAddressHex}. Expected valid Ethereum address format (0x + 40 hex characters).`,
          );
        }
        return null;
      }
      const validatorAddressHex = hexOpReturnData.slice(40);
      try {
        // 🔧 FIX: Safe validator address decoding with proper validation
        const bytes = Buffer.from(validatorAddressHex, "hex");
        // Check if the bytes contain only printable ASCII characters (bech32 addresses should be ASCII)
        for (let i = 0; i < bytes.length; i++) {
          const byte = bytes[i];
          if (byte < 32 || byte > 126) {
            // Outside printable ASCII range
            if (txid) {
              this.logger.debug(
                `Invalid validator address encoding in tx ${txid}: contains non-printable characters at position ${i}.`,
              );
            }
            return {
              imuachainAddressHex,
              validatorAddress: "",
            };
          }
        }
        // Use TextDecoder with fatal flag to catch encoding errors
        const validatorAddress = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        // Additional format validation - bech32 addresses should only contain alphanumeric characters
        if (!/^[a-zA-Z0-9]+$/.test(validatorAddress)) {
          if (txid) {
            this.logger.debug(
              `Invalid validator address characters in tx ${txid}: ${validatorAddress}. Expected alphanumeric characters only.`,
            );
          }
          return {
            imuachainAddressHex,
            validatorAddress: "",
          };
        }
        // Validate the validator address format (should be bech32 with 'im' prefix)
        if (!this.isValidValidatorAddress(validatorAddress)) {
          if (txid) {
            this.logger.debug(
              `Invalid validator address format in tx ${txid}: ${validatorAddress}. Expected bech32 format with 'im' prefix (e.g., im1qfvcnh0acfywk0k5ew0ppwpev9plmrxjxa5h3da).`,
            );
          }
          // Return with empty validator address when invalid
          return {
            imuachainAddressHex,
            validatorAddress: "",
          };
        }
        return {
          imuachainAddressHex,
          validatorAddress,
        };
      } catch (error) {
        if (txid) {
          this.logger.debug(
            `Error decoding validator address in tx ${txid}: ${error instanceof Error ? error.message : String(error)}. Check validator address encoding and format.`,
          );
        }
        // Return with empty validator address when conversion fails
        return {
          imuachainAddressHex,
          validatorAddress: "",
        };
      }
    } else {
      // Unsupported format
      if (txid) {
        this.logger.debug(
          `Unsupported OP_RETURN data length in tx ${txid}: ${length} bytes. Supported formats: 20 bytes (IMUA address only) or 61 bytes (IMUA address + validator address).`,
        );
      }
      return null;
    }
  }
}

// Only start the service when this file is executed directly (e.g. via ts-node),
// so importing the module in tests does not spawn background loops/timers.
if (require.main === module) {
  const monitor = new MonitorBtcSrv(180, 15000, 10000);
  monitor.start();
}
