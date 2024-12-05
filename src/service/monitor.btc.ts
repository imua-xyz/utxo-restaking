import { btcConfig } from "../config/config";
import { createLogger } from "../utils/logger";
import { getAddressTxs, getBlockHeight, getTransactionStatus } from "../network/network";
import { DBHelper } from "../utils/dbhelper";
import { ClientChain, CrossChainTx } from "../types/crossChainTxTypes";
import { BigNumber } from "bignumber.js";

/**
 * Service for monitoring Bitcoin transactions
 * This class handles the monitoring of incoming Bitcoin transactions for a specific address,
 * processes them, and stores relevant cross-chain transaction information.
 */
class MonitorBtcSrv {
  private timer: NodeJS.Timeout | null = null;
  private isMonitoringActive = true;
  private processedTxs: Set<string> = new Set<string>();
  private logger: ReturnType<typeof createLogger>;
  private readonly MIN_CONFIRMATIONS = 6;
  private readonly MIN_AMOUNT = 0.0001; // BTC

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
      serviceName: "MonitorBtcSrv",
      logDir: "logs/btc-monitor",
      level: "info",
    });
    this.setupSignalHandlers();
  }

  /**
   * Sets up signal handlers to gracefully shut down the application
   * when receiving termination signals like SIGINT and SIGTERM.
   * @private
   * @returns {void}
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
    this.logger.info("MonitorBtcSrv stopped");
  }

  /**
   * Start the monitoring service
   * @param errInterval - Optional: new error interval (in milliseconds)
   * @param okInterval - Optional: new OK interval (in milliseconds)
   * @public
   */
  public start(errInterval?: number, okInterval?: number): void {
    if (errInterval) this.errInterval = errInterval;
    if (okInterval) this.okInterval = okInterval;
    this.init();
    this.runMonitoring()
      .then(() => {
        this.logger.info("Monitoring started successfully.");
      })
      .catch((error) => {
        this.logger.error("Error starting monitoring:", { error });
      });
  }

  /**
   * Initialize the class by loading processed transactions
   * @private
   */
  private init(): void {
    this.loadProcessedTxs()
      .then(() => {
        this.logger.info("Initialization completed.");
      })
      .catch((error) => {
        this.logger.error("Error during initialization:", { error });
      });
  }

  /**
   * Load processed transaction tags from the database
   * This method retrieves all previously processed transaction tags from the database
   * and adds them to the in-memory set of processed transactions.
   * @private
   * @returns {Promise<void>}
   */
  private async loadProcessedTxs(): Promise<void> {
    try {
      const rows = await DBHelper.queryMysql("SELECT tx_tag FROM t_deposit_btc_txs");
      rows.forEach((row: { tx_tag: string }) => {
        this.processedTxs.add(row.tx_tag);
      });
      this.logger.info(`Loaded ${rows.length} txTags from database.`);
    } catch (error) {
      this.logger.error("Error loading txTags from database:", { error });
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
        "INSERT INTO t_deposit_btc_txs (tx_tag, tx_id, vout, from_chain," +
          " to_chain, from_address, to_address,vault_address, amount, fee," +
          " tx_time, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,?)",
        [
          tx.txTag,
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
        ],
      );
    } catch (error) {
      this.logger.error(`Error saving cross-chain transaction ${tx.txTag} to database:`, { error });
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
      const results = await DBHelper.queryMysql("SELECT tx_id FROM t_withdraw_btc_txs WHERE status != 'success'", []);
      return results.map((row: any) => row.tx_id);
    } catch (error) {
      this.logger.error("Error getting non-success transactions:", { error });
      return [];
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
   * Processes transactions for a given Bitcoin address, identifying and saving valid cross-chain transactions.
   * This method filters out transactions based on the following criteria:
   * - Transactions with fewer confirmations than MIN_CONFIRMATIONS
   * - Transactions where the input is from the vault address itself
   * - Transactions with an amount less than MIN_AMOUNT
   *
   * @private
   * @param {string} address - The Bitcoin address (vault address) to process transactions for.
   * @param {string} baseUrl - The base URL for the Bitcoin API.
   * @returns {Promise<void>}
   * @throws Will log an error if there's an issue processing the transactions.
   */
  private async processDepositTransactions(address: string, baseUrl: string): Promise<void> {
    try {
      const transactions = await getAddressTxs(address, baseUrl);
      for (const tx of transactions) {
        // Skip if confirmations are less than MIN_CONFIRMATIONS
        if (tx.status.confirmed && tx.status.block_height) {
          const currentHeight = await getBlockHeight(baseUrl);
          const confirmations = currentHeight - tx.status.block_height + 1;
          if (confirmations < this.MIN_CONFIRMATIONS) {
            continue;
          }
        } else {
          // Skip unconfirmed transactions
          continue;
        }
        let isFromVault = false;
        // Check if any input is from the vault address
        for (const input of tx.vin) {
          if (input.prevout.scriptpubkey_address === address) {
            isFromVault = true;
            break;
          }
        }
        // Skip this transaction if it's from the vault
        if (isFromVault) continue;

        for (let vout = 0; vout < tx.vout.length; vout++) {
          const output = tx.vout[vout];
          if (output.scriptpubkey_address !== address) continue;

          // Check if the amount is greater than or equal to MIN_AMOUNT
          const amount = this.satoshiToBTC(output.value);
          if (amount.isLessThan(this.MIN_AMOUNT)) continue;
          const txTag = `${tx.txid.toLowerCase()}-${vout}`;
          if (!this.processedTxs.has(txTag)) {
            const opReturnOutput = tx.vout.find((output: any) => output.scriptpubkey_type === "op_return");
            if (!opReturnOutput) {
              this.logger.info(`No OP_RETURN output found in transaction ${tx.txid}. Skipping.`);
              continue;
            }
            const hexOpReturnData = opReturnOutput.scriptpubkey.slice(4);
            const rawOpReturnData = Buffer.from(hexOpReturnData, "hex").toString("utf8");
            this.logger.info(`Found OP_RETURN hex data: ${hexOpReturnData}, raw data: ${rawOpReturnData}`);
            // TODO: optimize the next step.
            // const proof = await getTxProof(tx.txid, baseUrl);
            // await submitToCrossChainBridge(tx, proof, opReturnData, "exoAddressInHex");
            const crossChainTx: CrossChainTx = {
              txTag: txTag,
              txId: tx.txid,
              vout: vout,
              fromChain: ClientChain.BTC,
              toChain: ClientChain.EXO, // Assuming EXO is the destination chain
              fromAddress: tx.vin[0].prevout.scriptpubkey_address,
              toAddress: rawOpReturnData, //exo address corresponding to btc address
              vaultAddress: btcConfig.VAULT_ADDRESS,
              amount: amount.toString(),
              fee: this.satoshiToBTC(tx.fee || 0).toString(),
              txTime: new Date(tx.status.block_time * 1000),
              status: "pending",
            };

            await this.saveCrossChainTx(crossChainTx);
            this.processedTxs.add(txTag);
          }
        }
      }
    } catch (error) {
      this.logger.error(`Error processing transactions for address ${address}:`, { error });
    }
  }

  /**
   * Process withdraw transactions in batches.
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
      this.logger.error("Error in processWithdrawTransactions:", { error });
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
    const baseUrl = btcConfig.BITCOIN_RPC;

    try {
      const [depositResult, withdrawResult] = await Promise.allSettled([
        this.processDepositTransactions(address, baseUrl),
        this.processWithdrawTransactions(),
      ]);

      // Handle deposit result
      if (depositResult.status === "fulfilled") {
        this.logger.info(`Successfully processed deposit transactions for address ${address}`);
      } else {
        this.logger.error(`Error processing deposit transactions for address ${address}:`, {
          error: depositResult.reason,
        });
      }

      // Handle withdraw result
      if (withdrawResult.status === "fulfilled") {
        this.logger.info("Successfully processed withdraw transactions");
      } else {
        this.logger.error("Error processing withdraw transactions:", { error: withdrawResult.reason });
      }
    } catch (error) {
      // This catch block will only execute if there's an error in the Promise.allSettled itself,
      // which is highly unlikely but included for completeness
      this.logger.error(`Unexpected error in monitorTransactions for address ${address}:`, { error });
    }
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
      // Clear existing timer (if any)
      if (this.timer != null) {
        clearTimeout(this.timer);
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
      // Perform monitoring operation
      await this.monitorTransactions(btcConfig.VAULT_ADDRESS);

      // After operation is complete, clear the timeout timer
      if (this.timer != null) {
        clearTimeout(this.timer);
        this.timer = null;
      }

      // Schedule the next monitoring run
      setTimeout(() => this.runMonitoring(), this.okInterval);
    } catch (ex) {
      this.logger.error("Error during monitoring:", { error: ex });
      // Retry after error interval
      setTimeout(() => this.runMonitoring(), this.errInterval);
    }
  }

  /**
   * Converts Satoshi to BTC
   * @private
   * @param {string | number} satoshi - The amount of Satoshi to convert
   * @returns {BigNumber} The converted amount in BTC, rounded to 8 decimal places
   * @description
   * This function converts Satoshi (the smallest unit of Bitcoin) to BTC.
   * The conversion uses the BigNumber library to ensure precision,
   * and the result is rounded to 8 decimal places.
   */
  private satoshiToBTC(satoshi: string | number): BigNumber {
    return BigNumber(satoshi).shiftedBy(-btcConfig.BTC_DECIMALS);
  }
}

// Create and start the monitor
const monitor = new MonitorBtcSrv(300, 60000, 30000);
monitor.start();
