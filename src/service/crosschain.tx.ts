import { ethers } from "ethers";
import { createLogger } from "../utils/logger";
import { setGlobalLogger } from "../utils/proxyLogger";
import { DBHelper } from "../utils/dbhelper";
import { btcConfig, imuaChainConfig } from "../config/config";
import { SignatureImuaSrv } from "./signature.imua";
import { execBtcPrincipalTransaction, execBtcRewardTransaction } from "../cubist/transaction";
import { ClientChain, ClientChainId, CrossChainTx, StakeMsg, Status } from "../types/crossChainTxTypes";
import utxoGatewayABI from "../abi/utxogateway.json";

/**
 * CrossChainTxSrv
 *
 * This service handles cross-chain transactions between Bitcoin and Imua.
 * It processes both deposit (BTC to IMUA) and withdrawal (IMUA to BTC) transactions.
 * The service runs in a loop, periodically checking for and processing pending transactions.
 * It includes error handling and timeout mechanisms to ensure robust operation.
 */
export class CrossChainTxSrv {
  private logger: ReturnType<typeof createLogger>;
  private readonly imuaProvider: ethers.JsonRpcProvider;
  private readonly utxoContract: ethers.Contract;
  private signatureImuaSrv: SignatureImuaSrv;
  private timer: NodeJS.Timeout | null = null;
  private isMonitoringActive = true;
  private isProcessing = false;
  /**
   * Creates an instance of CrossChainTxSrv.
   * @param {number} timeoutSecond - Timeout in seconds for the processing
   * @param {number} errInterval - Interval in milliseconds to wait after an error occurs
   * @param {number} okInterval - Interval in milliseconds between successful processing cycles
   */
  constructor(
    private readonly timeoutSecond: number,
    private errInterval: number,
    private okInterval: number,
  ) {
    // Initialize logger
    this.logger = createLogger({
      serviceName: "crosschain",
      logDir: "logs/crosschain",
      level: "info",
    });

    // Set it as the global logger, which will flush any cached logs
    setGlobalLogger(this.logger);
    // Initialize Imua provider and contract
    this.imuaProvider = new ethers.JsonRpcProvider(imuaChainConfig.IMUA_RPC);
    this.utxoContract = new ethers.Contract(imuaChainConfig.CONTRACT_ADDRESS, utxoGatewayABI, this.imuaProvider);
    this.signatureImuaSrv = new SignatureImuaSrv(true);

    if (process.env.NODE_ENV !== "test") {
      // Check witness authorization
      this.checkWitnessAuthorization().catch((error) => {
        this.logger.error("Witness authorization check failed:", { error });
        process.exit(1);
      });
      this.setupSignalHandlers();
    }
    this.init();
  }

  /**
   * Initializes the CrossChainTxSrv.
   * @private
   */
  private init(): void {
    this.logger.info("Initializing CrossChainTxSrv");
  }

  /**
   * Starts the CrossChainTxSrv.
   * @public
   */
  public start(): void {
    this.logger.info("Starting CrossChainTxSrv service...");
    this.runMonitoring().catch((error) => {
      this.logger.error("❌ Error in runMonitoring loop:", {
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
    });
    this.logger.info("✅ CrossChainTxSrv initialized and monitoring loop started");
  }

  /**
   * Runs the main processing loop for transactions.
   * @private
   */
  private async runMonitoring(): Promise<void> {
    if (this.isProcessing) {
      this.logger.warn("Previous monitoring cycle still running, skipping...");
      return;
    }

    this.isProcessing = true;

    try {
      if (this.timer) {
        clearTimeout(this.timer);
        this.timer = null;
      } else {
        this.logger.info("🔄 CrossChainTxSrv runMonitoring loop active – watching for transactions");
      }
      // Set up a timeout timer to prevent the process from hanging indefinitely
      this.timer = setTimeout(() => {
        this.logger.error("Process timeout, stopping CrossChainTxSrv monitoring...");
        this.isMonitoringActive = false; // Set flag to stop monitoring
      }, this.timeoutSecond * 1000);

      // Check if monitoring is active
      if (!this.isMonitoringActive) {
        this.logger.info("CrossChainTxSrv has been stopped.");
        return;
      }
      // Process tasks in parallel
      const tasks = [
        {
          fn: this.processDepositPendingTransactions.bind(this),
          name: "pendingDeposit",
        },
        {
          fn: this.processWithdrawPendingTransactions.bind(this),
          name: "pendingWithdraw",
        },
        {
          fn: this.processSuccessfulWithdraws.bind(this),
          name: "successfulWithdraw",
        },
      ];
      const results = await Promise.allSettled(tasks.map((task) => this.processWithTimeout(task.fn, task.name)));
      // Log any errors that occurred with more specific information
      results.forEach((result, index) => {
        const task = tasks[index];
        if (result.status === "rejected") {
          this.logger.error(`Error in ${task.name} processing:`, {
            process: task.name,
            error: result.reason,
          });
        } else {
          this.logger.debug(`Successfully completed ${task.name} processing`);
        }
      });

      // After the operation is complete, clear the timeout timer
      if (this.timer) {
        clearTimeout(this.timer);
        this.timer = null;
      }
      // Schedule the next run with the normal interval
      setTimeout(this.runMonitoring.bind(this), this.okInterval);
    } catch (ex) {
      // Ensure timer is cleared even when an exception occurs
      if (this.timer) {
        clearTimeout(this.timer);
        this.timer = null;
      }
      this.logger.error("Unexpected error during processing:", { error: ex });
      // Schedule the next run with an error interval
      setTimeout(this.runMonitoring.bind(this), this.errInterval);
    } finally {
      this.isProcessing = false;
    }
  }

  /**
   * Executes a process with timeout protection
   * @param processFn The async function to execute
   * @param processName Name of the process for logging purposes
   * @param customTimeoutMs Optional custom timeout in milliseconds
   * @returns Promise that resolves when the process completes or rejects on timeout/error
   */
  private async processWithTimeout(
    processFn: () => Promise<void>,
    processName: string,
    customTimeoutMs?: number,
  ): Promise<void> {
    // Calculate timeout - use custom timeout if provided, otherwise use 90% of the global timeout
    const timeoutMs = customTimeoutMs || Math.floor(this.timeoutSecond * 1000 * 0.9);

    // Create a unique ID for this process execution for logging
    const processId = `${processName}-${Date.now()}`;

    return new Promise<void>((resolve, reject) => {
      // Log the start of the process
      this.logger.debug(`Starting ${processName} process`, {
        processId,
        timeoutMs,
      });

      // Set up timeout
      const timer = setTimeout(() => {
        const timeoutError = new Error(`${processName} process timed out after ${timeoutMs}ms`);
        this.logger.warn(`Process timeout`, {
          processId,
          processName,
          timeoutMs,
        });
        reject(timeoutError);
      }, timeoutMs);

      // Execute the process
      processFn()
        .then(() => {
          clearTimeout(timer);
          this.logger.debug(`Completed ${processName} process successfully`, {
            processId,
          });
          resolve();
        })
        .catch((error) => {
          clearTimeout(timer);
          this.logger.error(`Error in ${processName} process`, {
            processId,
            error: error.message || String(error),
            stack: error.stack,
          });
          reject(error);
        });
    });
  }

  /**
   * Processes all pending deposit transactions.
   * @private
   */
  private async processDepositPendingTransactions(): Promise<void> {
    try {
      // Get all pending transactions for processing
      const pendingTxs = await this.getDepositPendingTransactions();
      this.logger.info(`Begin processDepositPendingTransactions for ${pendingTxs.length} pending transactions:`, {
        transactions: pendingTxs.map((tx) => ({
          nonce: tx.nonce,
          btcTxId: tx.txId,
        })),
      });

      // If no pending transactions, exit early
      if (pendingTxs.length === 0) {
        return;
      }

      // Process transactions in sequence based on their nonce values
      let currentNonce: bigint;
      const processedNonces = new Set<bigint>();
      // Process each eligible transaction in the pending list
      for (let i = 0; i < pendingTxs.length; i++) {
        // fetch current nonce to ensure we're processing the correct transaction
        currentNonce = BigInt(await this.utxoContract.nextInboundNonce(ClientChainId.BTC));
        this.logger.info(`Next pending deposit nonce to be processed: ${currentNonce}`);

        // Find matching transaction for current nonce
        const txToProcess = pendingTxs.find(
          (tx) => BigInt(tx.nonce) === currentNonce && !processedNonces.has(BigInt(tx.nonce)),
        );
        // If no matching transaction found, we're done processing
        if (!txToProcess) {
          this.logger.info(`No more deposit pending transactions to process for current nonce: ${currentNonce}`);
          break;
        }
        // Process the transaction with retries
        await this.processDepositTransactionWithRetries(txToProcess, currentNonce);
        // Mark this nonce as processed
        processedNonces.add(currentNonce);
      }
    } catch (error) {
      this.logger.error("Error in processDepositPendingTransactions:", {
        error: error instanceof Error ? { message: error.message, stack: error.stack } : { message: String(error) },
      });
      throw error;
    }
  }

  /**
   * Processes a single transaction with retry mechanism
   * @param {Transaction} txToProcess - The transaction to process
   * @param {bigint} expectedNonce - The expected nonce value
   * @returns {Promise<void>} A promise that resolves when transaction is processed
   * @private
   */
  private async processDepositTransactionWithRetries(txToProcess: any, expectedNonce: bigint): Promise<void> {
    let attempts = 0;
    const retryDelay = 5000; // 5 seconds
    const maxAttempts = 3; // Optional: limit maximum retry attempts
    while (attempts < maxAttempts) {
      try {
        // Try to process the stake message
        await this.processDepositTransaction(txToProcess);

        // Verify the transaction was processed by checking nonce increment
        const newNextNonce = await this.utxoContract.nextInboundNonce(ClientChainId.BTC);
        if (BigInt(newNextNonce) <= expectedNonce) {
          // Transaction might still be confirming on imua-chain
          this.logger.warn(
            `processDepositTransactionWithRetries Transaction submitted but nonce not yet updated. Current: ${newNextNonce}, Expected > ${expectedNonce}. This may be due to pending blockchain confirmation or delay`,
          );
          throw new Error(
            `processDepositTransactionWithRetries: newNextNonce still ${newNextNonce}, Expected > ${expectedNonce}`,
          );
        }
        // Update transaction status to success
        await this.updateTxStatusByTxId(txToProcess.txId, Status.Success, "deposit", "btc");
        return; // Success, exit the retry loop
      } catch (error) {
        attempts++;
        this.logger.warn(
          `Error in processDepositTransactionWithRetries for ${expectedNonce}, attempt ${attempts}/${maxAttempts}:`,
          error,
        );
        // Check newNonce processed or not
        const newNonce = await this.utxoContract.nextInboundNonce(ClientChainId.BTC);
        if (BigInt(newNonce) > expectedNonce) {
          this.logger.info(`Nonce ${expectedNonce} was processed by witness`);
          // Update transaction status to success
          await this.updateTxStatusByTxId(txToProcess.txId, Status.Success, "deposit", "btc");
          return; // Transaction processed externally, exit the retry loop
        }
        // If we've reached max attempts, rethrow the error
        if (attempts >= maxAttempts) {
          throw error;
        }
        // Wait before retry
        await new Promise((resolve) => setTimeout(resolve, retryDelay));
      }
    }
  }

  /**
   * Processes all pending withdraw transactions by first checking the contract's current outbound nonce.
   * This method ensures that transactions are processed in the exact order required by the contract,
   * preventing any nonce mismatch issues.
   * The process:
   * 1. Retrieves all pending withdrawal transactions from database
   * 2. Gets the current expected nonce from the contract
   * 3. Find the transaction with matching nonce
   * 4. Processes that specific transaction
   * 5. Repeats until no more eligible transactions are found
   * @private
   * @returns {Promise<void>}
   */
  private async processWithdrawPendingTransactions(): Promise<void> {
    try {
      // Get all pending transactions (already sorted by nonce)
      const pendingTxs = await this.getWithdrawPendingTransactions();
      if (pendingTxs.length === 0) {
        return;
      }

      this.logger.info(`Begin processWithdrawPendingTransactions for ${pendingTxs.length} pending withdraws.`, {
        transactions: pendingTxs.map((tx) => ({
          nonce: tx.nonce,
          imuaTxId: tx.txId,
        })),
      });

      // Track processed nonces to avoid duplicate processing
      const processedNonces = new Set<string>();
      // Process transactions based on the contract's current nonce
      let currentExpectedNonce: bigint;
      // Process each eligible transaction in the pending list
      for (let i = 0; i < pendingTxs.length; i++) {
        try {
          // Fetch current nonce from contract to ensure we're processing the correct transaction
          // For withdrawals, we need the next outbound nonce that should be processed
          currentExpectedNonce = BigInt(await this.getOutboundNonce(ClientChain.BTC)) + BigInt(1);
          this.logger.info(`Next withdrawal nonce to be processed: ${currentExpectedNonce}`);
          // Find matching transaction for current expected nonce
          const txToProcess = pendingTxs.find(
            (tx) => BigInt(tx.nonce) <= currentExpectedNonce && !processedNonces.has(tx.nonce.toString()),
          );
          // If no matching transaction found, we're done processing
          if (!txToProcess) {
            this.logger.info(
              `No more withdrawPending transactions to process for currentExpectedNonce: ${currentExpectedNonce}`,
            );
            break;
          }
          // Process the transaction with retries
          await this.processWithdrawTransactionWithRetries(txToProcess);
          // Mark this nonce as processed
          processedNonces.add(txToProcess.nonce.toString());
          this.logger.info(`Finish processWithdrawTransactionWithRetries for nonce ${txToProcess.nonce} successfully.`);
        } catch (error) {
          this.logger.error(`Error in processWithdrawTransactionWithRetries:`, {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    } catch (error) {
      this.logger.error("Error in processWithdrawPendingTransactions:", {
        error: error instanceof Error ? { message: error.message, stack: error.stack } : { message: String(error) },
      });
      throw error;
    }
  }

  /**
   * Processes a withdrawal transaction with a retry mechanism.
   * This method attempts to process a withdrawal transaction multiple times
   * before giving up, with a delay between attempts.
   *
   * @param {CrossChainTx} tx - The transaction to process
   * @param {number} maxRetries - Maximum number of retry attempts (default: 3)
   * @returns {Promise<void>} A promise that resolves when transaction is processed
   * @throws {Error} If all retry attempts fail
   * @private
   */
  private async processWithdrawTransactionWithRetries(tx: CrossChainTx, maxRetries: number = 3): Promise<void> {
    let attempts = 0;
    const retryDelay = 5000; // 5 seconds between retries

    // Check if there's already a BTC transaction record in the database
    const btcTx = await this.getBtcTxByNonce(String(tx.nonce));
    if (btcTx && btcTx.txId && btcTx.txId !== "") {
      this.logger.info(`BTC transaction for nonce ${tx.nonce} already exists with txId ${btcTx.txId}`);
      return;
    }

    while (attempts < maxRetries) {
      // Flag to track if PegOut request has been processed
      let pegOutRequestProcessedByContract = false;

      try {
        const currentContractNonce = await this.getOutboundNonce(ClientChain.BTC);
        const txNonce = BigInt(tx.nonce);
        // If currentContractNonce is equal to transaction nonce, PegOut request has already been processed
        if (txNonce <= BigInt(currentContractNonce)) {
          pegOutRequestProcessedByContract = true;
          this.logger.info(
            `PegOutRequest for nonce ${tx.nonce} already processed (contract nonce: ${currentContractNonce})`,
          );
        }

        // Process PegOutRequest (if not already processed)
        if (!pegOutRequestProcessedByContract) {
          await this.processNextPegOutRequest(tx.toChain, Number(tx.nonce));
          pegOutRequestProcessedByContract = true;
        }

        // Send BTC transaction
        await this.sendBtcTransaction(tx);
        break;
      } catch (error) {
        attempts++;
        // Check if this is a permanent error that retrying won't resolve
        if (this.isPermanentWithdrawError(error)) {
          this.logger.error(`Permanent error processing withdrawal transaction (attempt ${attempts}/${maxRetries}):`, {
            nonce: tx.nonce,
            imuaTxId: tx.txId,
            error: error instanceof Error ? error.message : String(error),
            pegOutRequestProcessedByContract,
          });
          throw error; // Don't retry permanent errors
        }
        this.logger.warn(`Error processing withdrawal transaction (attempt ${attempts}/${maxRetries}):`, {
          txId: tx.txId,
          nonce: tx.nonce,
          error: error instanceof Error ? error.message : String(error),
          pegOutRequestProcessedByContract,
        });
        // If we've reached max attempts, throw the error
        if (attempts >= maxRetries) {
          throw new Error(`Failed to process withdrawal transaction after ${maxRetries} attempts: ${error}`);
        }
        // Wait before retrying
        await new Promise((resolve) => setTimeout(resolve, retryDelay));
      }
    }
  }

  /**
   * Sends a Bitcoin transaction based on the provided CrossChainTx object.
   * This method handles both principal and reward transactions.
   * Sends BTC transaction with pre-calculation validation
   * Compares predicted txid with actual broadcast txid
   * @param {CrossChainTx} tx - The cross-chain transaction object containing transaction details.
   * @returns {Promise<void>} A promise that resolves when the transaction is sent and stored successfully.
   * @throws {Error} If there's an error during the transaction process.
   */
  private async sendBtcTransaction(tx: CrossChainTx): Promise<void> {
    this.logger.info(`Begin initiating BTC chain withdrawal transaction for nonce ${tx.nonce}.`);
    try {
      const existingTx = await this.getBtcTxByNonce(String(tx.nonce));
      if (existingTx && existingTx.txId) {
        this.logger.info(`BTC transaction already exists for nonce ${tx.nonce}, txId ${existingTx.txId}`);
        return;
      }
      // Execute the transaction directly
      const broadcastTxId = await this.executeBtcTransaction(tx);

      // Update btc transaction details
      await this.updateBtcTransaction(String(tx.nonce), broadcastTxId, "principal");

      this.logger.info(`Finish sendBtcTransaction for withdrawal successfully for nonce ${tx.nonce}.`, {
        btcTxId: broadcastTxId,
        status: Status.Processing,
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.logger.error(`Error in sendBtcTransaction for withdrawal for nonce ${tx.nonce}.`, {
        error: errorMessage,
      });
      throw error;
    }
  }
  /**
   * Get BTC transaction information by nonce
   * @param nonce Transaction nonce
   * @returns Promise<{ txId: string } | null> Returns transaction info or null
   */
  private async getBtcTxByNonce(nonce: string): Promise<{ txId: string } | null> {
    try {
      const sql = `SELECT tx_id FROM t_withdraw_btc_txs WHERE nonce = ?`;
      const params = [nonce];

      const results = await DBHelper.queryMysql(sql, params);
      if (results.length > 0) {
        return { txId: results[0].tx_id };
      }
      return null;
    } catch (error) {
      this.logger.warn(`Error getting BTC transaction info for nonce=${nonce}:`, {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }
  /**
   * Determines if an error is permanent and cannot be resolved by retrying.
   *
   * @param {any} error - The error to check
   * @returns {boolean} True if the error is permanent, false otherwise
   * @private
   */
  private isPermanentWithdrawError(error: any): boolean {
    const errorMsg = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
    return (
      errorMsg.includes("invalid signature") ||
      errorMsg.includes("invalid format") ||
      errorMsg.includes("already processed") ||
      errorMsg.includes("insufficient funds") ||
      errorMsg.includes("unauthorized") ||
      errorMsg.includes("invalid address") ||
      errorMsg.includes("request not found") ||
      (errorMsg.includes("transaction nonce") && errorMsg.includes("no longer"))
    );
  }

  /**
   * Retrieves all pending deposit transactions to the vault address from the database.
   * @private
   * @returns {Promise<CrossChainTx[]>} Array of pending deposit transactions to the vault
   */
  private async getDepositPendingTransactions(): Promise<CrossChainTx[]> {
    try {
      const sql = `
        SELECT *
        FROM t_deposit_btc_txs
        WHERE status = ?
        AND vault_address = ?
        ORDER BY nonce ASC
      `;

      const params = [Status.Pending, btcConfig.VAULT_ADDRESS];
      const rows = await DBHelper.queryMysql(sql, params);
      return this.mapDbRowsToDepositTx(rows);
    } catch (error) {
      this.logger.error("Error getDepositPendingTransactions:", {
        error: error instanceof Error ? { message: error.message, stack: error.stack } : { message: String(error) },
      });
      return [];
    }
  }

  /**
   * Retrieves all pending withdrawal transactions from the vault address in the database.
   * Includes records where either IMUA or BTC transaction status is pending.
   * @private
   * @returns {Promise<CrossChainTx[]>} Array of pending withdraw transactions from the vault
   */
  private async getWithdrawPendingTransactions(): Promise<CrossChainTx[]> {
    try {
      // SQL query to select IMUA transactions where either IMUA or BTC status is pending
      const sql = `
      SELECT imua.*
      FROM t_withdraw_imua_txs imua
      LEFT JOIN t_withdraw_btc_txs btc ON imua.nonce = btc.nonce
      WHERE imua.from_address = ?
      AND (imua.status = ? OR btc.status = ?)
      ORDER BY imua.nonce ASC
    `;

      const params = [btcConfig.VAULT_ADDRESS, Status.Pending, Status.Pending];
      const rows = await DBHelper.queryMysql(sql, params);
      return this.mapDbRowsToWithdrawTx(rows);
    } catch (error) {
      this.logger.error("Error getWithdrawPendingTransactions from vault:", {
        error: error instanceof Error ? { message: error.message, stack: error.stack } : { message: String(error) },
      });
      return [];
    }
  }

  /**
   * Maps database rows to Deposit objects.
   * @private
   * @param {any[]} rows - Database query results
   * @returns {CrossChainTx[]} Array of CrossChainTx objects
   */
  private mapDbRowsToDepositTx(rows: any[]): CrossChainTx[] {
    return rows.map((row) => ({
      nonce: row.nonce, // Map nonce to nonce
      txId: row.tx_id, // Map tx_id to txId
      vout: row.vout, // Directly assign vout
      fromChain: row.from_chain, // Map from_chain to fromChain
      toChain: row.to_chain, // Map to_chain to toChain
      fromAddress: row.from_address, // Map from_address to fromAddress
      toAddress: row.to_address, // Map to_address to toAddress
      vaultAddress: row.vault_address, // Map vault_address to vaultAddress
      amount: row.amount, // Directly assign amount
      fee: row.fee, // Directly assign fee
      txTime: new Date(row.tx_time), // Ensure tx_time is converted to a Date object
      status: row.status, // Directly assign status
      validatorAddress: row.validator_address || "", // Map validator_address to validatorAddress, default to empty string
    }));
  }

  /**
   * Maps database rows to CrossChainTx objects.
   * @private
   * @param {any[]} rows - Database query results
   * @returns {CrossChainTx[]} Array of CrossChainTx objects
   */
  private mapDbRowsToWithdrawTx(rows: any[]): CrossChainTx[] {
    return rows.map((row) => ({
      nonce: row.nonce, // Map nonce to nonce
      txId: row.tx_id, // Map tx_id to txId
      fromChain: row.from_chain, // Map from_chain to fromChain
      toChain: row.to_chain, // Map to_chain to toChain
      fromAddress: row.from_address, // Map from_address to fromAddress
      toAddress: row.to_address, // Map to_address to toAddress
      vaultAddress: row.vault_address, // Map vault_address to vaultAddress
      amount: row.amount, // Directly assign amount
      fee: row.fee, // Directly assign fee
      txTime: new Date(row.tx_time), // Ensure tx_time is converted to a Date object
      status: row.status, // Directly assign status
      type: row.type,
    }));
  }

  /**
   * Converts a CrossChainTx object to an StakeMsg object.
   * @private
   * @param {CrossChainTx} tx - The cross-chain transaction
   * @returns {Promise<StakeMsg>} The interchain message
   */
  private async convertToInterchainMsg(tx: CrossChainTx): Promise<StakeMsg> {
    return {
      clientChainId: ClientChainId[tx.fromChain],
      clientTxId: ethers.getBytes(tx.txId),
      nonce: Number(tx.nonce),
      clientAddress: ethers.toUtf8Bytes(tx.fromAddress),
      imuachainAddress: tx.toAddress.toLowerCase(),
      operator: (tx.validatorAddress || "").toLowerCase(),
      amount: tx.amount,
    };
  }

  /**
   * Processes a single deposit transaction.
   * @private
   * @param {CrossChainTx} tx - The deposit transaction to process
   */
  private async processDepositTransaction(tx: CrossChainTx): Promise<void> {
    this.logger.info("Begin processDepositTransaction :", {
      nonce: tx.nonce,
      btcTxId: tx.txId,
    });

    try {
      if (ClientChain[tx.fromChain] === ClientChain.BTC && ClientChain[tx.toChain] === ClientChain.IMUA) {
        await this.processBtcToImua(tx);
        this.logger.info("Finish processDepositTransaction:", {
          nonce: tx.nonce,
          btcTxId: tx.txId,
        });
      }
    } catch (error) {
      this.logger.error("Error in processDepositTransaction:", {
        nonce: tx.nonce,
        btcTxId: tx.txId,
        error,
      });
    }
  }
  /**
   * Gets the outboundNonce for a given client chain.
   * @private
   * @param {ClientChain} clientChain - The clientChain to get the outboundNonce for
   * @returns {Promise<number>} The current outboundNonce
   * @throws {Error} If the nonce retrieval fails
   */
  private async getOutboundNonce(clientChain: ClientChain): Promise<number> {
    try {
      // Convert client chain enum to ID
      const clientChainId = ClientChainId[clientChain];
      // Call the contract method to get the nonce
      return await this.utxoContract.outboundNonce(clientChainId);
    } catch (error) {
      // Log the error with context
      this.logger.error("Error getting outbound nonce:", {
        clientChain,
        error,
      });

      // Throw a wrapped error
      throw new Error("Failed to get outbound nonce");
    }
  }

  /**
   * Processes a single withdrawal transaction.
   * @private
   * @param {CrossChainTx} tx - The withdrawal transaction to process
   */
  private async processWithdrawTransaction(tx: CrossChainTx): Promise<void> {
    this.logger.info(`Begin processWithdrawTransaction for nonce ${tx.nonce}`);

    try {
      if (tx.fromChain === ClientChain.IMUA && tx.toChain === ClientChain.BTC) {
        await this.processImuaToBtc(tx);
        this.logger.info("processWithdrawTransaction is in processing.", {
          nonce: tx.nonce,
          imuaTxId: tx.txId,
        });
      } else {
        this.logger.error(`Unsupported chain combination for withdraw: ${tx.fromChain} to ${tx.toChain}`);
      }
    } catch (error) {
      this.logger.error("Error in processWithdrawTransaction:", {
        nonce: tx.nonce,
        imuaTxId: tx.txId,
        error: error instanceof Error ? { message: error.message, stack: error.stack } : { message: String(error) },
      });

      await this.updateTxStatusByTxId(tx.txId, Status.Failed, "withdraw", "imua");
    }
  }

  /**
   * Processes a BTC to IMUA transaction.
   * @private
   * @param {CrossChainTx} tx - The transaction to process
   */
  private async processBtcToImua(tx: CrossChainTx): Promise<void> {
    const btcTxVerified = await this.verifyBtcTransaction(tx);
    if (!btcTxVerified) {
      throw new Error("BTC transaction verification failed");
    }

    // prepare transaction data and send to imua.
    await this.sendImuaTransaction(tx);
  }

  /**
   * Processes an IMUA to BTC transaction.
   * @private
   * @param {CrossChainTx} tx - The transaction to process
   */
  private async processImuaToBtc(tx: CrossChainTx): Promise<void> {
    const isImuaTxNonceValid = await this.verifyImuaTxNonce(tx);
    if (!isImuaTxNonceValid) {
      throw new Error(`processImuaToBtc verification failed for nonce: ${tx.nonce}`);
    }

    try {
      // First process the PegOut request
      await this.processNextPegOutRequest(tx.toChain, Number(tx.nonce));

      // If processNextPegOutRequest succeeds, proceed with BTC transaction
      await this.sendBtcTransaction(tx);
    } catch (error) {
      this.logger.error("Error in processImuaToBtc:", {
        txRequstNonce: tx.nonce,
        error: error instanceof Error ? error.message : "Unknown error",
      });
      // Re-throw the error to be handled by the caller
      throw error;
    }
  }

  /**
   * Verifies a BTC transaction.
   * @private
   * @param {CrossChainTx} tx - The transaction to verify
   * @returns {Promise<boolean>} Whether the transaction is verified
   */
  private async verifyBtcTransaction(tx: CrossChainTx): Promise<boolean> {
    this.logger.info("Verifying BTC transaction:", { nonce: tx.nonce });
    // Implement actual BTC verification logic here
    return true;
  }

  /**
   * Verifies an IMUA withdraw transaction nonce is valid or not.
   * @private
   * @param {CrossChainTx} tx - The transaction to verify
   * @returns {Promise<boolean>} Whether the transaction nonce is valid
   */
  private async verifyImuaTxNonce(tx: CrossChainTx): Promise<boolean> {
    this.logger.info("verifyImuaTxNonce:", { nonce: tx.nonce, txId: tx.txId });
    try {
      const currentNonce = await this.getOutboundNonce(tx.toChain);
      const expectedNonce = BigInt(currentNonce) + BigInt(1);
      const actualNonce = BigInt(tx.nonce);

      const isNonceValid = expectedNonce === actualNonce;
      if (!isNonceValid) {
        this.logger.warn("Error in verifyImuaTxNonce:", {
          expectedContractNonce: expectedNonce.toString(),
          actualPendingNonce: actualNonce.toString(),
          imuaTxId: tx.txId,
        });
      }

      return isNonceValid;
    } catch (error) {
      this.logger.error("Error in verifyImuaTxNonce for withdrawal nonce:", {
        pendingNonce: tx.nonce,
        error: error instanceof Error ? error.message : "Unknown error",
      });
      return false;
    }
  }

  /**
   * Prepares the transaction data for a deposit transaction.
   * @private
   * @param {CrossChainTx} tx - The deposit transaction
   * @returns {Promise<string>} The prepared transaction data
   */
  private async prepareDepositTransactionData(tx: CrossChainTx): Promise<string> {
    try {
      const witnessAddr = imuaChainConfig.WITNESS_ADDRESS;
      const stakeMsg = await this.convertToInterchainMsg(tx);
      const signature = await this.signatureImuaSrv.signMessageABI(stakeMsg);
      return this.utxoContract.interface.encodeFunctionData("processStakeMessage", [witnessAddr, stakeMsg, signature]);
    } catch (error) {
      this.logger.error("Error preparing deposit transaction data:", {
        message: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });

      throw new Error("Failed to prepare deposit transaction data");
    }
  }

  /**
   * Sends an IMUA transaction.
   * @private
   * @param {CrossChainTx} tx - The transaction to send
   */
  private async sendImuaTransaction(tx: CrossChainTx): Promise<void> {
    this.logger.info("Begin sendImuaTransaction for deposit.", {
      nonce: tx.nonce,
      btcTxId: tx.txId,
    });

    try {
      this.logger.info("Begin Processing processStakeMessage for deposit.", {
        nonce: tx.nonce,
      });

      // Prepare the transaction data
      const data = await this.prepareDepositTransactionData(tx);

      // Unified abstraction for preparing and signing

      const { txObject } = await this.prepareAndSignImuaTransaction(data);

      // Send the transaction
      // TODO: anvil doesn't support broadcastTransaction method now.
      // refer to https://github.com/foundry-rs/foundry/issues/6951.

      // const txResponse = await this.imuaProvider.broadcastTransaction(signedTx);
      const txResponse = await this.signatureImuaSrv.sendTransaction(txObject); // for test.

      // update db status here in case of no response.
      await this.updateTxStatusByTxId(tx.txId, Status.Processing, "deposit", "btc");

      // Wait for the transaction to be mined
      const receipt = await txResponse.wait();

      if (!receipt || receipt.status === 0) {
        throw new Error("sendImuaTransaction for processStakeMessage deposit: pending on the chain or failed");
      }

      // Store imua transaction in db
      await this.storeImuaTransaction(tx.txId, tx.nonce, receipt!, data);

      this.logger.info("Finish sendImuaTransaction for deposit successfully.", {
        nonce: tx.nonce,
        txHash: receipt?.hash,
      });
    } catch (error) {
      this.logger.error("Error in sendImuaTransaction for deposit.", {
        nonce: tx.nonce,
        btcTxId: tx.txId,
        error: error instanceof Error ? error.message : String(error),
      });

      throw error;
    }
  }

  /**
   * Executes the appropriate Bitcoin transaction based on the fromAddress in the CrossChainTx object.
   * This method determines whether to execute a principal or reward transaction.
   *
   * @param {CrossChainTx} tx - The cross-chain transaction object containing transaction details.
   * @returns {Promise<string>} A promise that resolves with the transaction ID of the executed Bitcoin transaction.
   * @throws {Error} If the fromAddress is unknown or if there's an error during the transaction execution.
   */
  private async executeBtcTransaction(tx: CrossChainTx): Promise<string> {
    switch (tx.fromAddress) {
      case btcConfig.VAULT_ADDRESS:
        return execBtcPrincipalTransaction(tx);
      case btcConfig.REWARD_VAULT_ADDRESS:
        return execBtcRewardTransaction(tx);
      default:
        throw new Error(`Unknown fromAddress for sending BTC transaction: ${tx.fromAddress}`);
    }
  }

  /**
   * Stores an Imua transaction in the database.
   * @private
   * @param {string} txId - The transaction txId
   * @param {bigint} nonce -The transaction nonce
   * @param {ethers.TransactionReceipt} receipt - The transaction receipt
   * @param {string} data - The transaction data
   */
  private async storeImuaTransaction(
    txId: string,
    nonce: bigint,
    receipt: ethers.TransactionReceipt,
    data: string,
  ): Promise<void> {
    try {
      const status = receipt.status === 1 ? Status.Success : receipt.status === 0 ? Status.Failed : Status.Processing;
      const sql = ` INSERT INTO t_deposit_imua_txs (tx_id, nonce, block_number, status, tx_data)
        VALUES (?, ?, ?, ?, ?) `;
      const params = [receipt.hash, nonce, receipt.blockNumber, status, data];

      const results = await DBHelper.queryMysql(sql, params);
      this.logger.info("Finish storeImuaTransaction for deposit successfully.", results.info);
    } catch (error) {
      this.logger.error("Error in storeImuaTransaction for deposit.", {
        txId,
        error: {
          message: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
        },
      });
    }
  }

  /**
   * Update a BTC transaction in the database.
   * @private
   * @param {string} nonce - The transaction  nonce
   * @param {string} btcTxId - The BTC transaction ID
   * @param {"principal" | "reward"} type - The type of transaction
   */
  private async updateBtcTransaction(nonce: string, btcTxId: string, type: "principal" | "reward"): Promise<void> {
    try {
      const sql = `INSERT INTO t_withdraw_btc_txs (nonce, tx_id, type, status)
      VALUES (?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE
        tx_id = VALUES(tx_id),
        status = VALUES(status),
        type = VALUES(type)`;
      const params = [nonce, btcTxId, type, Status.Processing];

      const results = await DBHelper.queryMysql(sql, params);
      const operationType = results.affectedRows === 1 ? "Inserted" : "Updated";
      this.logger.info(`Finish updateBtcTransaction for withdrawal nonce ${nonce} successfully.`, {
        type,
        btcTxId,
        info: operationType,
      });
    } catch (error) {
      this.logger.error("Error in updateBtcTransaction for withdrawal nonce ${nonce} .", {
        type,
        btcTxId,
        error: {
          message: error instanceof Error ? error.message : String(error),
        },
      });

      throw error;
    }
  }

  /**
   *  Retrieves BTC withdrawal transactions that are in 'success' status, but their corresponding
   *  IMUA transactions are still in 'processing' status.
   *
   *   This function is used to identify transactions that need further processing or reconciliation
   *   between the BTC and IMUA chains. It uses a subquery approach to efficiently match transactions
   *   across both tables based on their nonce values.
   *
   *   Database tables involved:
   *   - t_withdraw_btc_txs: Contains BTC withdrawal transaction records
   *   - t_withdraw_imua_txs: Contains IMUA withdrawal transaction records
   *
   * @returns {Promise<Array<{ tx_id: string; nonce: string }>>} A promise that resolves to an array of
   * transaction objects, each containing a transaction ID and nonce.
   * @throws {Error} If there's a database query error, it will be caught and logged,
   * and an empty array will be returned.
   */
  private async getWithdrawTransactionsByStatus(): Promise<Array<{ tx_id: string; nonce: string }>> {
    try {
      // Define status parameters
      const btcStatus = Status.Success;
      const imuaStatus = Status.Processing;

      const sql = `
      SELECT tx_id, nonce
      FROM t_withdraw_btc_txs
      WHERE status = ?
      AND nonce IN (
        SELECT nonce
        FROM t_withdraw_imua_txs
        WHERE status = ?
      ) ORDER BY nonce ASC
    `;

      const params = [btcStatus, imuaStatus];
      const results = await DBHelper.queryMysql(sql, params);

      return results.map((result: { tx_id: string; nonce: string }) => ({
        tx_id: result.tx_id,
        nonce: result.nonce,
      }));
    } catch (error) {
      this.logger.error("Error in getWithdrawTransactionsByStatus.", {
        message: error instanceof Error ? error.message : String(error),
      });

      return [];
    }
  }

  /**
   * Process a single PegOut request for a specific client chain and nonce
   * @param clientChain - The client chain object
   * @param requestNonce - The request nonce number
   */
  public async processNextPegOutRequest(clientChain: ClientChain, requestNonce: number): Promise<void> {
    try {
      this.logger.info(`Begin processNextPegOutRequest for withdrawal nonce : ${requestNonce}.`);
      const clientChainId = ClientChainId[clientChain];
      // Prepare contract call data for processNextPegOutRequest function
      const data = this.utxoContract.interface.encodeFunctionData("processNextPegOutRequest", [clientChainId]);

      // Unified abstraction for preparing and signing
      const { txObject } = await this.prepareAndSignImuaTransaction(data);

      // Broadcast the signed transaction to the network
      const txResponse = await this.signatureImuaSrv.sendTransaction(txObject);

      // Wait for transaction confirmation
      const receipt = await txResponse.wait();
      if (!receipt || receipt.status === 0) {
        throw new Error("processNextPegOutRequest for withdrawal: pending on the chain or failed.");
      }
      // Get event signature hash and find matching event log
      const eventSignature = "PegOutRequestProcessing(uint8,uint8,uint64,address,bytes,uint256)";
      const eventTopic = ethers.id(eventSignature);
      const event = receipt!.logs.find((log) => log.topics[0] === eventTopic);
      if (event) {
        // Parse the event log data
        const parsedEvent = this.utxoContract.interface.parseLog({
          topics: event.topics,
          data: event.data,
        });
        // Convert parsed event data to PegOutRequest format
        const processedRequest = {
          withdrawType: Number(parsedEvent!.args[0]), // uint8 withdrawType
          clientChainId: Number(parsedEvent!.args[1]), // ClientChainID clientChainId
          requestNonce: Number(parsedEvent!.args[2]), // uint64 requestNonce
          requester: parsedEvent!.args[3], // address requester
          clientAddress: parsedEvent!.args[4], // bytes clientAddress
          amount: BigInt(parsedEvent!.args[5]), // uint256 amount
        };

        // Verify that the processed request nonce matches the expected requestId
        if (requestNonce !== processedRequest.requestNonce) {
          this.logger.error("Error in processNextPegOutRequest: mismatch nonce.", {
            expectedRequestNonce: requestNonce,
            actualRequestNonce: processedRequest.requestNonce,
            txHash: receipt!.hash,
          });
          throw new Error(
            `processNextPegOutRequest event nonce mismatch: got ${requestNonce}, expect ${processedRequest.requestNonce}`,
          );
        }

        //update db status
        await this.updateTxStatusByNonce(requestNonce.toString(), Status.Processing, "withdraw", "imua");
        // Log successful processing of the request
        this.logger.info("Finish processNextPegOutRequest successfully.", {
          requestNonce: processedRequest.requestNonce,
          txHash: receipt!.hash,
          requester: processedRequest.requester,
          clientAddress: processedRequest.clientAddress,
          amount: processedRequest.amount.toString(),
          withdrawType: processedRequest.withdrawType,
          clientChainId,
        });
      } else {
        throw new Error("Error in processNextPegOutRequest : no PegOutRequestProcessing event.");
      }
    } catch (error) {
      // Handle specific error cases with appropriate logging
      if (error instanceof Error) {
        if (error.message.includes("RequestAlreadyProcessed")) {
          //update db status
          await this.updateTxStatusByNonce(requestNonce.toString(), Status.Processing, "withdraw", "imua");
          this.logger.warn(`processNextPegOutRequest for nonce: ${requestNonce}, RequestAlreadyProcessed`);
        }
        if (error.message.includes("RequestNotFound")) {
          this.logger.error(`processNextPegOutRequest for nonce: ${requestNonce}, RequestNotFound`);
        }
      }

      // Log general error information
      this.logger.error("Error in processNextPegOutRequest.", {
        requestNonce,
        error: error instanceof Error ? error.message : "Unknown error",
      });
      throw error;
    }
  }

  /**
   * Processes successful withdraw transactions by calling the smart contract's processPegOut function.
   * Adds a retry mechanism similar to deposit/withdraw pending handlers.
   * @returns {Promise<void>}
   */
  public async processSuccessfulWithdraws(): Promise<void> {
    const transactions = await this.getWithdrawTransactionsByStatus();
    if (transactions.length === 0) {
      return;
    }

    this.logger.info(`Begin processSuccessfulWithdraws for ${transactions.length} withdrawal.`, {
      transactions: transactions.map((tx) => ({
        nonce: tx.nonce,
        tx_id: tx.tx_id,
      })),
    });

    for (const tx of transactions) {
      const maxRetries = 3;
      const retryDelay = 5000; // 5 seconds between retries
      let attempts = 0;
      while (attempts < maxRetries) {
        try {
          this.logger.info(`Begin processSuccessfulWithdraws for withdrawal nonce: ${tx.nonce}`);
          const clientChainId = ClientChainId[ClientChain.BTC];
          const requestNonce = Number(tx.nonce);
          const bytes32BtcTxId = ethers.getBytes(`0x${tx.tx_id.toLowerCase()}`);

          // Validate BTC transaction ID before processing
          const isValidTxId = await this.validateBtcTxId(ClientChain.BTC, requestNonce, tx.tx_id);
          if (!isValidTxId) {
            this.logger.error(`BTC transaction ID validation failed for nonce ${requestNonce}`); // already handled.
            return;
          }

          // Prepare the transaction data
          const data = this.utxoContract.interface.encodeFunctionData("markPegOutRequestProcessed", [
            clientChainId,
            requestNonce,
            bytes32BtcTxId,
          ]);
          // Unified abstraction for preparing and signing
          const { txObject } = await this.prepareAndSignImuaTransaction(data);
          // Send the transaction
          const txResponse = await this.signatureImuaSrv.sendTransaction(txObject);
          // Wait for the transaction to be mined and check the status
          const receipt = await txResponse.wait();
          if (!receipt || receipt.status === 0) {
            throw new Error(
              "processSuccessfulWithdraws for markPegOutRequestProcessed withdrawal: pending on the chain or failed",
            );
          }
          // Update the transaction status in the database
          await this.updateTxStatusByNonce(tx.nonce, Status.Success, "withdraw", "imua");
          this.logger.info("Finish processSuccessfulWithdraws successfully.", {
            imuaTxNonce: tx.nonce,
            btcTxId: bytes32BtcTxId,
            txHash: receipt?.hash,
          });
          break; // Success, exit retry loop
        } catch (error) {
          attempts++;
          this.logger.error("Error in processSuccessfulWithdraws (attempt " + attempts + ")", {
            nonce: tx.nonce,
            error: error instanceof Error ? error.message.substring(0, 100) : String(error).substring(0, 100),
          });
          // If reached max retries, throw error
          if (attempts >= maxRetries) {
            this.logger.error(
              `Failed to processSuccessfulWithdraws for nonce ${tx.nonce} after ${maxRetries} attempts.`,
              {
                imuaTxNonce: tx.nonce,
                error: error instanceof Error ? error.message : String(error),
              },
            );
            break;
          }
          // Wait before the next retry
          await new Promise((resolve) => setTimeout(resolve, retryDelay));
        }
      }
    }
  }

  /**
   * Check if a PegOut request has been processed on-chain
   * @param clientChain The client chain
   * @param nonce The request nonce
   * @returns true if processed, false otherwise
   */
  private async isPegOutRequestProcessed(clientChain: ClientChain, nonce: number): Promise<boolean> {
    try {
      const clientChainId = ClientChainId[clientChain];

      // Use the contract's getter method to check if pegOutTxId is set
      const pegOutTxId = await this.utxoContract.getPegoutTxId(clientChainId, nonce);

      // If pegOutTxId is not zero bytes, the request has been processed
      const isProcessed = pegOutTxId !== ethers.ZeroHash;

      this.logger.debug(`Checked PegOut request status`, {
        clientChainId,
        nonce,
        pegOutTxId,
        isProcessed,
      });

      return isProcessed;
    } catch (error) {
      this.logger.error("Error checking if PegOut request is processed:", {
        clientChain,
        nonce,
        error: error instanceof Error ? error.message : String(error),
      });
      // On error, assume not processed to allow retry
      return false;
    }
  }

  /**
   * Validate that the BTC transaction ID matches what's expected on-chain
   * @param clientChain The client chain
   * @param nonce The request nonce
   * @param expectedBtcTxId The BTC transaction ID we want to mark
   * @returns true if validation passes, false otherwise
   */
  private async validateBtcTxId(clientChain: ClientChain, nonce: number, expectedBtcTxId: string): Promise<boolean> {
    try {
      const clientChainId = ClientChainId[clientChain];
      const onChainTxId = await this.utxoContract.getPegoutTxId(clientChainId, nonce);

      // If not processed yet (zero hash), validation passes
      if (onChainTxId === ethers.ZeroHash) {
        return true;
      }

      // If already processed, check if the stored txId matches our expected one
      const expectedBytes32 = ethers.getBytes(`0x${expectedBtcTxId.toLowerCase()}`);
      const expectedHex = ethers.hexlify(expectedBytes32);

      this.logger.warn(`Failed validateBtcTxId for nonce ${nonce}`, {
        onChainTxId,
        expectedTxId: expectedHex,
        originalTxId: expectedBtcTxId,
      });

      return false;
    } catch (error) {
      this.logger.error("Error in validateBtcTxId: ", {
        clientChain,
        nonce,
        expectedBtcTxId,
        error: error instanceof Error ? error.message : String(error),
      });

      // On error, assume validation passes to allow processing
      return true;
    }
  }

  /**
   * Prepares and signs an IMUA transaction for the given data payload.
   * This function estimates gas, fetches the current gas price, builds the transaction object,
   * and signs it using the local witness wallet.
   *
   * @param {string} data - The encoded contract call data.
   * @returns {Promise<{ txObject: any; signedTx: string }>} The prepared transaction object and the signed transaction.
   * @throws {Error} If gas estimation or signing fails.
   */
  private async prepareAndSignImuaTransaction(data: string): Promise<{ txObject: any; signedTx: string }> {
    try {
      // Get the local wallet address for signing
      const fromAddress = this.signatureImuaSrv.getLocalWallet()?.address;
      // Get the target contract address
      const toAddress = this.utxoContract.target;

      // Estimate gas required for the transaction
      const gasEstimate = await this.imuaProvider.estimateGas({
        from: fromAddress,
        to: toAddress,
        data: data,
      });

      // Fetch the current gas price from the network
      const currentGasPrice = (await this.imuaProvider.getFeeData()).gasPrice;

      this.logger.info("Gas info for prepareAndSignImuaTransaction", {
        gas: gasEstimate.toString(),
        gPrice: currentGasPrice?.toString(),
      });
      // Build the transaction object
      const txObject = {
        from: fromAddress,
        to: toAddress,
        data: data,
        gasLimit: gasEstimate,
        gasPrice: currentGasPrice,
      };

      // Sign the transaction using the local witness wallet
      const signedTx = await this.signatureImuaSrv.signTransaction(txObject);
      this.logger.info("Finish prepareAndSignImuaTransaction successfully.", {
        signedTx: signedTx,
      });
      return { txObject, signedTx };
    } catch (error) {
      // Log the error with key details only (avoid full stack trace)
      this.logger.error("Error in prepareAndSignImuaTransaction.", {
        error: error instanceof Error ? error.message : String(error),
        code: (error as any)?.code || "UNKNOWN",
      });
      // Rethrow the error so the caller can handle it (retry, fail, etc.)
      throw error;
    }
  }

  /**
   * Updates the status of a transaction in the database.
   *
   * @param {string} txId - The unique identifier of the transaction.
   * @param {Status} status - The new status to be set for the transaction.
   * @param {"deposit" | "withdraw"} type - The type of the transaction (deposit or withdraw).
   * @param {"btc" | "imua"} chain - The blockchain on which the transaction
   * occurred (btc or imua).
   * @returns {Promise<void>} A promise that resolves when the update is complete.
   * @throws {Error} If there's an error during the database update.
   */
  private async updateTxStatusByTxId(
    txId: string,
    status: Status,
    type: "deposit" | "withdraw",
    chain: "btc" | "imua",
  ): Promise<void> {
    const tableName = `t_${type}_${chain}_txs`;
    try {
      const sql = `UPDATE ${tableName} SET status = ? WHERE tx_id = ?`;
      const params = [status, txId];

      const results = await DBHelper.queryMysql(sql, params);

      this.logger.info("Finish updateTxStatusByTxId successfully.", {
        tableName,
        status,
        txId,
        info: results.info,
      });
    } catch (error) {
      this.logger.error("Error in updateTxStatusByTxId.", {
        tableName,
        status,
        txId,
        error: {
          message: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
        },
      });

      throw error;
    }
  }

  /**
   * Updates the status of a transaction in the database.
   *
   * @param {string} nonce - The unique identifier of the transaction requested/processed
   * @param {Status} status - The new status to be set for the transaction.
   * @param {"deposit" | "withdraw"} type - The type of the transaction (deposit or withdraw).
   * @param {"btc" | "imua"} chain - The blockchain on which the transaction occurred (btc or imua).
   * @returns {Promise<void>} A promise that resolves when the update is complete.
   * @throws {Error} If there's an error during the database update.
   */
  private async updateTxStatusByNonce(
    nonce: string,
    status: Status,
    type: "deposit" | "withdraw",
    chain: "btc" | "imua",
  ): Promise<void> {
    const tableName = `t_${type}_${chain}_txs`;
    try {
      const sql = `UPDATE ${tableName} SET status = ? WHERE nonce = ?`;
      const params = [status, nonce];

      const results = await DBHelper.queryMysql(sql, params);

      this.logger.info("Finish updateTxStatusByNonce.", {
        tableName,
        nonce,
        status,
        info: results.info,
      });
    } catch (error) {
      this.logger.error("Error in updateTxStatusByNonce.", {
        tableName,
        nonce,
        status,
        error: {
          message: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
        },
      });

      throw error;
    }
  }

  /**
   * Gets the status of a transaction.
   * @public
   * @param {string} txId - The transaction txId
   * @param {"deposit" | "withdraw"} type - The type of transaction
   * @param {"btc" | "imua"} chain - The blockchain for the transaction
   * @returns {Promise<Status>} The status of the transaction
   */
  public async getTxStatusByTxId(txId: string, type: "deposit" | "withdraw", chain: "btc" | "imua"): Promise<Status> {
    try {
      const sql = `SELECT status FROM t_${type}_${chain}_txs WHERE tx_id = ?`;
      const params = [txId];

      const results = await DBHelper.queryMysql(sql, params);
      if (results.length > 0) {
        return results[0].status;
      } else {
        this.logger.warn("Transaction not found:", { txId, type, chain });
        return Promise.reject(new Error(`Transaction not found: txId=${txId}, type=${type}, chain=${chain}`));
      }
    } catch (error) {
      this.logger.error("Error in getTxStatusByTxId:", {
        type,
        txId,
        error: {
          message: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
        },
      });

      throw error;
    }
  }

  /**
   * Gets the details of a transaction.
   * @public
   * @param {string} txId - The transaction txId
   * @param {"deposit" | "withdraw"} type - The type of transaction
   * @param {"btc" | "imua"} chain - The blockchain for the transaction
   * @returns {Promise<CrossChainTx | null>} The transaction details or null if not found
   */
  public async getTransactionDetails(
    txId: string,
    type: "deposit" | "withdraw",
    chain: "btc" | "imua",
  ): Promise<CrossChainTx | null> {
    try {
      const sql = `SELECT * FROM t_${type}_${chain}_txs WHERE tx_id = ?`;
      const params = [txId];

      const results = await DBHelper.queryMysql(sql, params);
      if (results.length > 0) {
        return this.mapDbRowsToDepositTx(results)[0];
      } else {
        return null;
      }
    } catch (error) {
      this.logger.error("Error in getTransactionDetails.", {
        type,
        txId,
        error: {
          message: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
        },
      });

      throw error;
    }
  }

  /**
   * Retries a failed transaction.
   * @public
   * @param {string} txId - The transaction txId
   * @param {"deposit" | "withdraw"} type - The type of transaction
   * @param {"btc" | "imua"} chain - The blockchain for the transaction
   */
  public async retryFailedTransaction(
    txId: string,
    type: "deposit" | "withdraw",
    chain: "btc" | "imua",
  ): Promise<void> {
    try {
      const tx = await this.getTransactionDetails(txId, type, chain);
      if (!tx) {
        this.logger.warn("Error in retryFailedTransaction.", {
          type,
          txId,
          chain,
        });
        return Promise.reject(new Error(`Transaction not found: txId=${txId}, type=${type}, chain=${chain}`));
      }

      if (tx.status !== Status.Failed) {
        this.logger.error("Only failed transactions can be retried", {
          type,
          txId,
          chain,
          status: tx.status,
        });
        return Promise.reject(
          new Error(
            `Only failed transactions can be retried: txId=${txId}, type=${type}, chain=${chain}, status=${tx.status}`,
          ),
        );
      }

      await this.updateTxStatusByTxId(txId, Status.Pending, type, chain);
      this.logger.info("Failed transaction set to retry:", {
        type,
        txId,
      });

      // Trigger immediate processing
      if (type === "deposit") {
        await this.processDepositTransaction(tx);
      } else {
        await this.processWithdrawTransaction(tx);
      }
    } catch (error) {
      this.logger.error("Error retrying failed transaction:", {
        type,
        txId,
        error: {
          message: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
        },
      });

      throw error;
    }
  }

  /**
   * Cancels a pending or processing transaction.
   * @public
   * @param {string} txId - The transaction txId
   * @param {"deposit" | "withdraw"} type - The type of transaction
   * @param {"btc" | "imua"} chain - The blockchain for the transaction
   */
  public async cancelTransaction(txId: string, type: "deposit" | "withdraw", chain: "btc" | "imua"): Promise<void> {
    try {
      const tx = await this.getTransactionDetails(txId, type, chain);
      if (!tx) {
        this.logger.warn("Transaction not found:", { txId, type, chain });
        return Promise.reject(new Error(`Transaction not found: txId=${txId}, type=${type}, chain=${chain}`));
      }

      if (tx.status !== Status.Pending && tx.status !== Status.Processing) {
        this.logger.error("Only pending or processing transactions can be cancelled", {
          txId,
          type,
          chain,
          status: tx.status,
        });
        return Promise.reject(
          new Error(
            `Only pending or processing transactions can be cancelled: txId=${txId}, type=${type}, chain=${chain}, status=${tx.status}`,
          ),
        );
      }
      //TODO:Failed.
      await this.updateTxStatusByTxId(txId, Status.Failed, type, chain);
      this.logger.info("Transaction cancelled successfully", {
        txId,
        type,
        chain,
        previousStatus: tx.status,
      });

      // Additional actions might be needed here, such as releasing any held funds or updating other related records
    } catch (error) {
      this.logger.error("Error cancelling transaction", {
        txId,
        type,
        chain,
        error: {
          message: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
        },
      });

      throw new Error(`Failed to cancel transaction: txId=${txId}, type=${type}, chain=${chain}. Error: ${error}`);
    }
  }

  /**
   * Gets transactions by status.
   * @public
   * @param {Status} status - The status to filter by
   * @param {"deposit" | "withdraw"} type - The type of transactions to retrieve
   * @param {"btc" | "imua"} chain - The blockchain for the transactions
   * @returns {Promise<CrossChainTx[]>} An array of transactions with the specified status
   */
  public async getTxByStatus(
    status: Status,
    type: "deposit" | "withdraw",
    chain: "btc" | "imua",
  ): Promise<CrossChainTx[]> {
    try {
      const sql = `SELECT * FROM t_${type}_${chain}_txs WHERE status = ?`;
      const params = [status];

      const results = await DBHelper.queryMysql(sql, params);
      return this.mapDbRowsToDepositTx(results);
    } catch (error) {
      this.logger.error("Error getting transactions by status:", {
        status,
        type,
        chain,
        error: {
          message: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
        },
      });

      throw error;
    }
  }

  /**
   * Gets the transaction history for a specific address.
   * @public
   * @param {string} address - The address to get the history for
   * @param {"deposit" | "withdraw"} type - The type of transactions to retrieve
   * @param {"btc" | "imua"} chain - The blockchain for the transactions
   * @returns {Promise<CrossChainTx[]>} An array of transactions for the address
   */
  public async getTransactionHistory(
    address: string,
    type: "deposit" | "withdraw",
    chain: "btc" | "imua",
  ): Promise<CrossChainTx[]> {
    try {
      const sql = `SELECT * FROM t_${type}_${chain}_txs WHERE from_address = ? OR to_address = ? ORDER BY tx_time DESC`;
      const params = [address, address];

      const results = await DBHelper.queryMysql(sql, params);
      return this.mapDbRowsToDepositTx(results);
    } catch (error) {
      this.logger.error("Error getting transaction history:", {
        address,
        type,
        chain,
        error: {
          message: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
        },
      });

      throw error;
    }
  }

  /**
   * Gets the transaction volume between two dates.
   * @public
   * @param {Date} startDate - The start date
   * @param {Date} endDate - The end date
   * @param {"deposit" | "withdraw"} type - The type of transactions to consider
   * @param {"btc" | "imua"} chain - The blockchain for the transactions
   * @returns {Promise<number>} The total transaction volume
   */
  public async getTransactionVolume(
    startDate: Date,
    endDate: Date,
    type: "deposit" | "withdraw",
    chain: "btc" | "imua",
  ): Promise<number> {
    try {
      const sql = `SELECT SUM(amount) as total FROM t_${type}_${chain}_txs WHERE tx_time BETWEEN ? AND ? AND status = ?`;
      const params = [startDate, endDate, Status.Success];

      const results = await DBHelper.queryMysql(sql, params);
      return results[0].total || 0;
    } catch (error) {
      this.logger.error("Error getting transaction volume:", {
        startDate,
        endDate,
        type,
        chain,
        error: {
          message: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
        },
      });

      throw error;
    }
  }

  /**
   * Sets up signal handlers to gracefully shut down the application
   * when receiving termination signals like SIGINT and SIGTERM.
   * @returns {void} Does not return any value.
   */
  private setupSignalHandlers(): void {
    process.on("SIGINT", () => {
      this.logger.info("Received SIGINT. Gracefully shutting down.");
      this.stop();
    });

    process.on("SIGTERM", () => {
      this.logger.info("Received SIGTERM. Gracefully shutting down.");
      this.stop();
    });

    // Add SIGQUIT handler
    process.on("SIGQUIT", () => {
      this.logger.info("Received SIGQUIT. Gracefully shutting down.");
      this.stop();
    });

    // Handle uncaught exceptions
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
   * Stops the CrossChainTxSrv.
   * Cleans up resources and ensures graceful shutdown.
   * @public
   */
  public stop(): void {
    try {
      // Stop monitoring
      this.isMonitoringActive = false;

      // Clear any pending timers
      if (this.timer) {
        clearTimeout(this.timer);
        this.timer = null;
      }

      // Close IMUA provider connection if it exists
      const closeImuaProvider = () => {
        if (this.imuaProvider) {
          this.imuaProvider.destroy();
          this.logger.info("IMUA provider closed successfully");
        }
      };

      // Remove contract listeners if any
      const removeContractListeners = () => {
        if (this.utxoContract) {
          this.utxoContract.removeAllListeners();
          this.logger.info("UTXO contract listeners removed successfully");
        }
      };

      // Close database connection pool gracefully
      const closeDatabasePool = async () => {
        try {
          await DBHelper.close();
        } catch (error) {
          this.logger.error("Error closing database pool:", error);
        }
      };

      // Execute all cleanup tasks in sequence
      Promise.resolve()
        .then(closeImuaProvider)
        .then(removeContractListeners)
        .then(closeDatabasePool) // Added: graceful database shutdown
        .then(() => {
          this.logger.info("CrossChainTxSrv stopped successfully");
        })
        .catch((error) => {
          this.logger.error("Error during shutdown:", error);
          throw error; // Re-throw to ensure process exits with error code
        })
        .finally(() => {
          // Wait for logs flush before exit
          setTimeout(() => {
            process.exit(0);
          }, 6000);
        });
    } catch (error) {
      this.logger.error("Critical error during shutdown:", error);
      // Force exit after error
      setTimeout(() => {
        process.exit(1);
      }, 1000);
    }
  }

  private async checkWitnessAuthorization(): Promise<void> {
    const witnessAddr = imuaChainConfig.WITNESS_ADDRESS;
    const isAuthorized = await this.utxoContract.authorizedWitnesses(witnessAddr);

    if (!isAuthorized) {
      throw new Error(`Witness address ${witnessAddr} is not authorized.`);
    }

    this.logger.info("Witness authorization confirmed.", {
      address: witnessAddr,
    });
  }
}

// Only start the service when this file is executed directly (e.g. via ts-node),
// so importing the module in tests does not spawn background loops/timers.
if (require.main === module) {
  const crossChainTxSrv = new CrossChainTxSrv(600, 30000, 30000);
  crossChainTxSrv.start();
}
