// src/services/monitor.imua.service.ts

import { ethers } from "ethers";
import { btcConfig, imuaChainConfig } from "../config/config";
import { DBHelper } from "../utils/dbhelper";
import { convertToBigDecimal, utf8BytesToString } from "../utils/utf8Utils";
import { createLogger } from "../utils/logger";
import { setGlobalLogger } from "../utils/proxyLogger";
import { ClientChain, EventData, Status } from "../types/crossChainTxTypes";
import utxoGatewayABI from "../abi/utxogateway.json";

/**
 * Service for monitoring Imua blockchain events
 */
class MonitorImuaSrv {
  private timer: NodeJS.Timeout | null = null;
  private isMonitoringActive = true;
  private logger: ReturnType<typeof createLogger>;
  private readonly imuaProvider: ethers.JsonRpcProvider | ethers.WebSocketProvider;
  private utxoContract: ethers.Contract;

  private readonly DEPOSIT_COMPLETED_EVENT = "DepositCompleted";
  private readonly WITHDRAW_PRINCIPAL_REQUESTED_EVENT = "WithdrawPrincipalRequested";
  private readonly WITHDRAW_REWARD_REQUESTED_EVENT = "WithdrawRewardRequested";
  private readonly DEPOSIT_AND_DELEGATION_COMPLETED_EVENT = "DepositAndDelegationCompleted";
  private readonly PEG_OUT_PROCESSED_EVENT = "PegOutRequestProcessed";
  private readonly PEG_OUT_PROCESSING_EVENT = "PegOutRequestProcessing";
  private readonly TRANSACTION_EXPIRED_EVENT = "TransactionExpired";
  private readonly PROOF_SUBMITTED_EVENT = "ProofSubmitted";

  /**
   * Constructor for MonitorImuaSrv
   *@param timeoutSecond - Timeout in seconds for the monitoring process
   *@param errInterval - Interval to wait after an error occurs (in milliseconds)
   *@param okInterval - Interval between successful monitoring cycles (in milliseconds)
   */
  constructor(
    private readonly timeoutSecond: number,
    private errInterval: number,
    private okInterval: number,
  ) {
    this.logger = createLogger({
      serviceName: "imuasrv",
      logDir: "logs/imuasrv",
      level: "debug",
    });
    // Set it as the global logger, which will flush any cached logs
    setGlobalLogger(this.logger);
    this.imuaProvider = imuaChainConfig.IMUA_RPC.startsWith("ws")
      ? new ethers.WebSocketProvider(imuaChainConfig.IMUA_RPC)
      : new ethers.JsonRpcProvider(imuaChainConfig.IMUA_RPC);
    this.utxoContract = new ethers.Contract(imuaChainConfig.CONTRACT_ADDRESS, utxoGatewayABI, this.imuaProvider);
    this.setupSignalHandlers();
  }

  /**
   * Sets up signal handlers to gracefully shut down the application
   * when receiving termination signals like SIGINT and SIGTERM.
   * @returns {void} Does not return any value.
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
    process.on("unhandledRejection", (reason, promise) => {
      this.logger.error("Unhandled Rejection at:", promise, "reason:", reason);
      this.stop();
    });
  }

  /**
   * Gracefully stops the MonitorImuaSrv service.
   * - Ensures idempotency: multiple calls to stop() are safe.
   * - Clears timers, removes contract event listeners, and closes providers.
   * - Ensures all resources are released and logs are flushed before exit.
   * @returns {void}
   */
  public stop(): void {
    try {
      // Mark monitoring as inactive to prevent further actions
      this.isMonitoringActive = false;
      // 1. Clear any active timer to prevent scheduled tasks
      if (this.timer) {
        clearTimeout(this.timer);
        this.timer = null;
      }
      // 2. Remove all contract event listeners to prevent memory leaks
      const removeContractListeners = () => {
        if (this.utxoContract) {
          this.utxoContract.removeAllListeners();
          this.logger.info("UTXO contract listeners removed successfully");
        }
      };
      // 3. Close IMUA WebSocket provider if it is being used
      const closeImuaProvider = async () => {
        if (this.imuaProvider instanceof ethers.WebSocketProvider) {
          try {
            await this.imuaProvider.destroy();
            this.logger.info("IMUA WebSocket provider closed successfully");
          } catch (err) {
            this.logger.warn("Error closing IMUA provider:", err);
          }
        }
        // ethers.JsonRpcProvider does not require explicit closing
      };
      // 4. Close database connection pool gracefully
      const closeDatabasePool = async () => {
        try {
          await DBHelper.close();
        } catch (error) {
          this.logger.error("Error closing database pool:", error);
        }
      };
      // 5. Execute all cleanup tasks in sequence
      Promise.resolve()
        .then(closeImuaProvider)
        .then(removeContractListeners)
        .then(closeDatabasePool) // Added: graceful database shutdown
        .then(async () => {
          this.logger.info("MonitorImuaSrv stopped gracefully");
        })
        .catch((error) => {
          this.logger.error("Error during shutdown:", error);
          // Re-throw to ensure process exits with error code
          throw error;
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

  /**
   * Start the monitoring service
   * @param errInterval - Optional: new error interval (in milliseconds)
   * @param okInterval - Optional: new OK interval (in milliseconds)
   * @returns {Promise<void>}
   */
  public async start(errInterval?: number, okInterval?: number): Promise<void> {
    this.logger.info("Starting MonitorImuaSrv service...");
    if (errInterval) this.errInterval = errInterval;
    if (okInterval) this.okInterval = okInterval;

    // Log network information
    await this.imuaProvider.on("network", (newNetwork, oldNetwork) => {
      if (oldNetwork) {
        this.logger.info(`Switched from network ${oldNetwork.name} to ${newNetwork.name}`);
      }
    });

    // Start the monitoring loop
    this.runMonitoring().catch((error) => {
      this.logger.error("❌ Error in runMonitoring loop:", {
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
    });
    this.logger.info("✅ MonitorImuaSrv initialized and monitoring loop started");
  }

  /**
   * Main monitoring loop
   * @private
   */
  private async runMonitoring(): Promise<void> {
    try {
      if (!this.timer) {
        this.logger.info("🔄 MonitorImuaSrv runMonitoring loop active - watching for transactions");
      }
      // Clear existing timer (if any)
      if (this.timer != null) {
        clearTimeout(this.timer);
      }

      // Set up a timeout timer to prevent the process from freezing indefinitely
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
      if (this.imuaProvider instanceof ethers.WebSocketProvider) {
        this.listenForEvents();
      } else {
        await this.scanBlocks();
      }

      // After the operation is complete, clear the timeout timer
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
   * Listen for blockchain events
   * @private
   */
  private listenForEvents(): void {
    this.listenForEvent(this.DEPOSIT_COMPLETED_EVENT, this.handleDepositCompletedEvent.bind(this));
    this.listenForEvent(this.WITHDRAW_PRINCIPAL_REQUESTED_EVENT, this.handleWithdrawPrincipalRequestedEvent.bind(this));
    this.listenForEvent(this.WITHDRAW_REWARD_REQUESTED_EVENT, this.handleWithdrawRewardRequestedEvent.bind(this));
    this.listenForEvent(this.PEG_OUT_PROCESSED_EVENT, this.handlePegOutProcessedEvent.bind(this));
    this.listenForEvent(this.PEG_OUT_PROCESSING_EVENT, this.handlePegOutProcessingEvent.bind(this));
    this.listenForEvent(this.TRANSACTION_EXPIRED_EVENT, this.handleTransactionExpiredEvent.bind(this));
    this.listenForEvent(this.PROOF_SUBMITTED_EVENT, this.handleProofSubmittedEvent.bind(this));
  }

  /**
   * Listen for a specific event
   * @param {string} eventName - The name of the event to listen for
   * @param {Function} handler - The handler function for the event
   * @private
   */
  private listenForEvent(eventName: string, handler: (...args: any[]) => void): void {
    const filter = this.utxoContract.filters[eventName]();
    this.utxoContract.on(filter, handler);
  }

  /**
   * Parse event data
   * @param {any} args - The event arguments
   * @param {string} eventType - The type of the event
   * @returns {EventData | null} Parsed event data or null if an event type is unknown
   * @private
   */
  private parseEventData(args: any, eventType: string): EventData | null {
    switch (eventType) {
      case this.DEPOSIT_COMPLETED_EVENT:
        return {
          clientChainId: args.clientChainId,
          clientTxId: args.clientTxId,
          depositorImAddr: ethers.getAddress(args.depositorImAddr.slice(0, 42)),
          depositorClientChainAddr: utf8BytesToString(args.depositorBtcAddr),
          amount: args.amount.toString(),
          updatedBalance: args.updatedBalance.toString(),
        };
      case this.WITHDRAW_PRINCIPAL_REQUESTED_EVENT:
        return {
          clientChainId: args.clientChainId,
          requestId: args.requestId.toString(),
          withdrawerImAddr: args.withdrawerImAddr,
          withdrawerClientChainAddr: utf8BytesToString(args.withdrawerClientChainAddr),
          amount: args.amount.toString(),
          updatedBalance: args.updatedBalance.toString(),
          txId: args.txId,
          txTime: args.txTime,
        };
      case this.WITHDRAW_REWARD_REQUESTED_EVENT:
        return {
          clientChainId: args.clientChainId,
          requestId: args.requestId,
          withdrawerImAddr: args.withdrawerImAddr,
          withdrawerClientChainAddr: utf8BytesToString(args.withdrawerClientChainAddr),
          amount: convertToBigDecimal(args.amount),
          updatedBalance: convertToBigDecimal(args.updatedBalance),
          txId: args.txId,
          txTime: args.txTime,
        };
      case this.PEG_OUT_PROCESSED_EVENT:
        return {
          clientChainId: args.clientChainId,
          requestId: args.requestNonce,
          clientTxId: args.pegOutTxId,
        };
      case this.PEG_OUT_PROCESSING_EVENT:
        return {
          withdrawType: args.withdrawType,
          clientChainId: args.clientChainId,
          requestId: args.requestNonce.toString(),
          withdrawerImAddr: args.requester,
          withdrawerClientChainAddr: utf8BytesToString(args.clientAddress),
          amount: args.amount.toString(),
        };
      default:
        return null; // Ignore unknown event types
    }
  }

  /**
   * Handle DepositCompleted event
   * @param {...any} args - Event arguments
   * @private
   */
  private async handleDepositCompletedEvent(...args: any[]) {
    const [clientChainId, clientTxId, depositorImAddr, depositorBtcAddr, amount, updatedBalance] = args;
    const eventData = this.parseEventData(
      {
        clientChainId,
        clientTxId,
        depositorImAddr,
        depositorBtcAddr,
        amount,
        updatedBalance,
      },
      this.DEPOSIT_COMPLETED_EVENT,
    );
    if (!eventData) return; // Ignore unknown event types
    this.logger.info(`${this.DEPOSIT_COMPLETED_EVENT} event detected:`, eventData);

    try {
      await this.updateDepositBtcTxStatus(eventData.clientTxId!, Status.Success);

      this.logger.info("Deposit logged successfully");
    } catch (error) {
      this.logger.error("Error processing deposit event:", error);
    }
  }

  /**
   * Handle WithdrawPrincipalRequested event
   * @param {...any} args - Event arguments
   * @returns {Promise<void>}
   * @private
   */
  private async handleWithdrawPrincipalRequestedEvent(...args: any[]): Promise<void> {
    // Handle logic for WithdrawPrincipalRequestedEvent
    const [
      clientChainId,
      requestId,
      withdrawerImuaAddr,
      withdrawerClientChainAddr,
      amount,
      updatedBalance,
      txId,
      txTime,
    ] = args;

    const eventData = this.parseEventData(
      {
        clientChainId,
        requestId,
        withdrawerImuaAddr,
        withdrawerClientChainAddr,
        amount,
        updatedBalance,
        txId,
        txTime,
      },
      this.WITHDRAW_PRINCIPAL_REQUESTED_EVENT,
    );
    if (!eventData) return; // Ignore unknown event types
    this.logger.info(`${this.WITHDRAW_PRINCIPAL_REQUESTED_EVENT} event detected:`, eventData);

    try {
      // Check if transaction has been processed using client chain ID
      const isProcessed = await this.isTransactionProcessed(requestId, clientChainId);

      // Set status based on processing state
      const status = isProcessed ? Status.Success : Status.Pending;
      await this.insertWithdrawalTxs(eventData, "principal", status);
      this.logger.info("Principal withdrawal request initiated:", eventData);
    } catch (error) {
      this.logger.error("Error processing principal withdrawal request event:", error);
    }
  }

  /**
   * Handle WithdrawRewardRequested event
   * @param {...any} args - Event arguments
   * @returns {Promise<void>}
   * @private
   */
  private async handleWithdrawRewardRequestedEvent(...args: any[]): Promise<void> {
    // Handle logic for WithdrawRewardRequestedEvent
    const [
      clientChainId,
      requestId,
      withdrawerImAddr,
      withdrawerClientChainAddr,
      amount,
      updatedBalance,
      txId,
      txTime,
    ] = args;
    const eventData = this.parseEventData(
      {
        clientChainId,
        requestId,
        withdrawerImAddr,
        withdrawerClientChainAddr,
        amount,
        updatedBalance,
        txId,
        txTime,
      },
      this.WITHDRAW_REWARD_REQUESTED_EVENT,
    );
    if (!eventData) return; // Ignore unknown event types
    this.logger.info(`${this.WITHDRAW_REWARD_REQUESTED_EVENT} event detected:`, eventData);

    try {
      // Check if transaction has been processed using client chain ID
      const isProcessed = await this.isTransactionProcessed(requestId, clientChainId);

      // Set status based on processing state
      const status = isProcessed ? Status.Success : Status.Pending;
      await this.insertWithdrawalTxs(eventData, "reward", status);
      this.logger.info("Reward withdrawal request initiated:", eventData);
    } catch (error) {
      this.logger.error("Error processing reward withdrawal request event:", error);
    }
    this.logger.info("Handling WithdrawRewardRequestedEvent", args);
  }

  /**
   * Handle PegOutProcessed event
   * @param {...any} args - Event arguments
   * @private
   */
  private async handlePegOutProcessedEvent(...args: any[]) {
    const [clientChainId, requestNonce, pegOutTxId] = args;
    const eventData = this.parseEventData({ clientChainId, requestNonce, pegOutTxId }, this.PEG_OUT_PROCESSED_EVENT);
    if (!eventData) return;
    this.logger.info(`${this.PEG_OUT_PROCESSED_EVENT} event detected:`, eventData);
    try {
      await this.updatePegOutStatus(eventData.requestId!, Status.Success);
      this.logger.info("Finish peg-out processed successfully", {
        requestId: eventData.requestId,
      });
    } catch (error) {
      this.logger.error("Error in processing peg-out processed event:", error);
    }
  }
  /**
   * Handle PegOutProcessing event
   * This event is emitted when a peg-out request is being processed
   * @param {...any} args - Event arguments
   * @private
   */
  private async handlePegOutProcessingEvent(...args: any[]) {
    const [withdrawType, clientChainId, requestNonce, requester, clientAddress, amount] = args;
    const eventData = this.parseEventData(
      {
        withdrawType,
        clientChainId,
        requestNonce,
        requester,
        clientAddress,
        amount,
      },
      this.PEG_OUT_PROCESSING_EVENT,
    );
    if (!eventData) return;
    this.logger.info(`${this.PEG_OUT_PROCESSING_EVENT} event detected:`, eventData);
    try {
      // Update the peg-out request status to "processing" in the database
      await this.updatePegOutStatus(eventData.requestId!, Status.Processing);
      this.logger.info("Peg-out processing status updated successfully", {
        requestId: eventData.requestId,
        withdrawerClientChainAddr: eventData.withdrawerClientChainAddr,
        amount: eventData.amount,
      });
    } catch (error) {
      this.logger.error("Error processing peg-out processing event:", {
        error,
        eventData,
      });
    }
  }

  /**
   * Insert a record for a peg-out processing event
   * @param {number} withdrawType - Withdraw type (1: principal, 2: reward)
   * @param {string} clientChainId - Client chain ID
   * @param {string} requestNonce - Request nonce
   * @param {string} requester - Requester address
   * @param {string} clientAddress - Client chain address
   * @param {string} amount - Amount being transferred
   * @returns {Promise<void>}
   * @private
   */
  private async insertPegOutProcessingRecord(
    withdrawType: number,
    clientChainId: string,
    requestNonce: string,
    requester: string,
    clientAddress: string,
    amount: string,
  ): Promise<void> {
    try {
      // Convert withdrawType to a readable string for better database records
      const withdrawTypeStr = withdrawType === 1 ? "principal" : "reward";
      await DBHelper.queryMysql(
        "INSERT INTO peg_out_processing (withdraw_type, client_chain_id, request_nonce, requester, client_address, amount, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, NOW())",
        [withdrawTypeStr, clientChainId, requestNonce, requester, clientAddress, amount, "processing"],
      );
      this.logger.info("Inserted peg-out processing record", {
        requestNonce,
        clientAddress,
        amount,
        withdrawType: withdrawTypeStr,
      });
    } catch (error) {
      this.logger.error("Error in inserting peg-out processing record:", {
        error,
        requestNonce,
        clientAddress,
      });
      throw error; // Re-throw to allow caller to handle
    }
  }
  /**
   * Handle TransactionExpired event
   * @param {...any} args - Event arguments
   * @private
   */
  private async handleTransactionExpiredEvent(...args: any[]) {
    const [clientTxId] = args;

    const eventData = this.parseEventData({ clientTxId }, this.TRANSACTION_EXPIRED_EVENT);
    if (!eventData) return;
    this.logger.info(`${this.TRANSACTION_EXPIRED_EVENT} event detected:`, eventData);

    try {
      await this.updateTransactionStatus(eventData.clientTxId!, "expired");
      this.logger.info("Transaction marked as expired");
    } catch (error) {
      this.logger.error("Error processing transaction expired event:", error);
    }
  }

  /**
   * Handle ProofSubmitted event
   * @param {...any} args - Event arguments
   * @private
   */
  private async handleProofSubmittedEvent(...args: any[]) {
    const [clientTxId, witness] = args;
    const eventData = this.parseEventData({ clientTxId, witness }, this.PROOF_SUBMITTED_EVENT);
    if (!eventData) return;
    this.logger.info(`${this.PROOF_SUBMITTED_EVENT} event detected:`, eventData);

    try {
      //TODO: handle proof for multi-witness.
      // await this.recordProofSubmission(eventData.clientTxId!, eventData.witness!, eventData.message!);
      this.logger.info("Proof submission recorded successfully");
    } catch (error) {
      this.logger.error("Error processing proof submitted event:", error);
    }
  }

  /**
   * Update PegOut status in t_withdraw_imua_txs table using a single SQL query
   * Only updates if the current status is different from the new status
   * @param {string} requestNonce - The request nonce
   * @param {string} status - The new status
   * @returns {Promise<void>}
   * @private
   */
  private async updatePegOutStatus(requestNonce: string, status: string): Promise<void> {
    try {
      // Use a single SQL statement with a condition to only update if the status is different
      const result = await DBHelper.queryMysql(
        "UPDATE t_withdraw_imua_txs SET status = ? WHERE nonce = ? AND status != ?",
        [status, requestNonce, status],
      );
      this.logger.info(`Finish updatePegOutStatus for : ${requestNonce} -> '${status}'`, { sqlInfo: result.info });
    } catch (error) {
      this.logger.error(
        `Error in updatePegOutStatus for ${requestNonce}:`,
        error instanceof Error ? { message: error.message, stack: error.stack } : { error },
      );
    }
  }

  /**
   * Update transaction status
   * @param {string} clientTxId - The transaction tag
   * @param {string} status - The new status
   * @returns {Promise<void>}
   * @private
   */
  private async updateTransactionStatus(clientTxId: string, status: string): Promise<void> {
    try {
      await DBHelper.queryMysql("UPDATE transactions SET status = ? WHERE" + " tx_id = ?", [status, clientTxId]);
      this.logger.info(`Updated transaction status: ${clientTxId} -> ${status}`);
    } catch (error) {
      this.logger.error(`Error updating transaction status for ${clientTxId}:`, error);
    }
  }

  /**
   * Record proof submission
   * @param {string} clientTxId - The transaction id
   * @param {string} witness - The address of the witness
   * @param {string} message - The proof message
   * @returns {Promise<void>}
   * @private
   */
  private async recordProofSubmission(clientTxId: string, witness: string, message: string): Promise<void> {
    try {
      await DBHelper.queryMysql("INSERT INTO proof_submissions (tx_id, witness, message) VALUES (?, ?, ?)", [
        clientTxId,
        witness,
        message,
      ]);
      this.logger.info(`Recorded proof submission for transaction: ${clientTxId}`);
    } catch (error) {
      this.logger.error(`Error recording proof submission for transaction ${clientTxId}:`, error);
    }
  }

  /**
   * Scans blocks on the Imua blockchain for relevant events.
   * This method processes blocks in batches to improve efficiency.
   * @private
   * @async
   * @returns {Promise<void>}
   */
  private async scanBlocks(): Promise<void> {
    const batchSize = 10; // Number of blocks to process in each batch
    let lastScannedBlock = await this.getLastScannedBlock();
    const latestBlock = await this.imuaProvider.getBlockNumber();

    while (lastScannedBlock < latestBlock) {
      const endBlock = Math.min(lastScannedBlock + batchSize, latestBlock);

      this.logger.info(`Scanning blocks from ${lastScannedBlock + 1} to ${endBlock}...`);

      // Process blocks in the current batch
      for (let blockNumber = lastScannedBlock + 1; blockNumber <= endBlock; blockNumber++) {
        const block = await this.imuaProvider.getBlock(blockNumber, true);

        if (block && block.transactions.length > 0) {
          this.logger.debug(`Processing block ${blockNumber} with ${block.transactions.length} transactions`);
          await this.processBlockTransactions(block);
        }
      }

      // Update the last scanned block number
      await this.updateLastScannedBlock(endBlock, lastScannedBlock);
      lastScannedBlock = endBlock;
    }
  }

  /**
   * Processes transactions within a single block.
   * @private
   * @async
   * @param {ethers.Block} block - The block to process
   * @returns {Promise<void>}
   */
  private async processBlockTransactions(block: ethers.Block): Promise<void> {
    const txPromises = block.transactions.map((tx) => this.imuaProvider.getTransactionReceipt(tx));
    const receipts = await Promise.all(txPromises);

    for (const receipt of receipts) {
      if (receipt && receipt.logs) {
        for (const log of receipt.logs) {
          if (log.address.toLowerCase() === imuaChainConfig.CONTRACT_ADDRESS.toLowerCase()) {
            const parsedLog = this.utxoContract.interface.parseLog(log);
            if (parsedLog) {
              try {
                await this.handleParsedLog(parsedLog, log.transactionHash, block.timestamp);
              } catch (error) {
                this.logger.error(`Error processing ${parsedLog.name} event:`, error);
              }
            }
          }
        }
      }
    }
  }

  /**
   * Scan for events
   * @returns {Promise<void>}
   * @private
   */
  private async scanEvents(): Promise<void> {
    try {
      let lastProcessedBlock = await this.getLastScannedBlock();
      const currentBlock = await this.imuaProvider.getBlockNumber();

      if (lastProcessedBlock < currentBlock) {
        const fromBlock = lastProcessedBlock + 1;

        // Store all event names in an array for easy iteration and management
        const eventNames = [
          this.DEPOSIT_COMPLETED_EVENT,
          this.DEPOSIT_AND_DELEGATION_COMPLETED_EVENT,
          this.WITHDRAW_PRINCIPAL_REQUESTED_EVENT,
          this.WITHDRAW_REWARD_REQUESTED_EVENT,
          this.PEG_OUT_PROCESSED_EVENT,
          this.PEG_OUT_PROCESSING_EVENT,
          this.TRANSACTION_EXPIRED_EVENT,
          this.PROOF_SUBMITTED_EVENT,
        ];

        // Query all events in parallel to improve performance
        const eventPromises = eventNames.map((eventName) =>
          this.utxoContract.queryFilter(eventName, fromBlock, currentBlock),
        );

        // Wait for all event queries to complete
        const eventsArray = await Promise.all(eventPromises);

        // Flatten the array of events into a single array
        const allEvents = eventsArray.flat();

        // Sort events by block number and transaction index to ensure the correct processing order
        allEvents.sort((a, b) => a.blockNumber - b.blockNumber || a.transactionIndex - b.transactionIndex);

        // Process each event
        for (const event of allEvents) {
          if (this.isEventLog(event)) {
            // await this.processEvent(event, txTime);
          } else {
            // Log a warning if a non-EventLog event is received
            this.logger.warn("Received non-EventLog event:", event);
          }
        }

        // Update the last scanned block
        await this.updateLastScannedBlock(currentBlock, lastProcessedBlock);
      }

      // Schedule next scan
      setTimeout(() => this.scanEvents(), 12000); // Scan every 12 seconds
    } catch (error) {
      this.logger.error("Error scanning events:", error);
      // Retry after a short delay
      setTimeout(() => this.scanEvents(), 6000);
    }
  }

  /**
   * Type guard to check if an event is an EventLog
   * @param {ethers.EventLog | ethers.Log} event - The event to check
   * @returns {boolean} True if the event is an EventLog, false otherwise
   * @private
   */
  private isEventLog(event: ethers.EventLog | ethers.Log): event is ethers.EventLog {
    return "eventName" in event && "args" in event;
  }

  /**
   * Get the last scanned block number from the database
   */
  private async getLastScannedBlock(): Promise<number> {
    try {
      const result = await DBHelper.queryMysql("SELECT MAX(block_number) as lastBlock FROM t_scanned_imua_blocks");
      return result[0].lastBlock || imuaChainConfig.START_BLOCK_HEIGHT;
    } catch (error) {
      this.logger.error("Error fetching last scanned block:", error);
      return imuaChainConfig.START_BLOCK_HEIGHT;
    }
  }

  /**
   * Update or insert the last scanned block number in the database
   * @param {number} currentBlockNumber - New block number to update to
   * @param {number} lastScannedBlockNumber - Previous block number (imuaChainConfig.START_BLOCK_HEIGH if it's the first time)
   * @returns {Promise<void>}
   * @private
   */
  private async updateLastScannedBlock(currentBlockNumber: number, lastScannedBlockNumber: number): Promise<void> {
    try {
      let query: string;
      let params: number[];

      if (lastScannedBlockNumber === imuaChainConfig.START_BLOCK_HEIGHT) {
        // First time or reset: Insert new record
        query = "INSERT INTO t_scanned_imua_blocks (block_number) VALUES (?) ON DUPLICATE KEY UPDATE block_number = ?";
        params = [currentBlockNumber, currentBlockNumber];
      } else {
        // Update existing record
        query = "UPDATE t_scanned_imua_blocks SET block_number = ? WHERE block_number = ?";
        params = [currentBlockNumber, lastScannedBlockNumber];
      }

      const result = await DBHelper.queryMysql(query, params);

      if (result.affectedRows > 0) {
        if (lastScannedBlockNumber === imuaChainConfig.START_BLOCK_HEIGHT) {
          this.logger.info(`Inserted or reset scanned block to: ${currentBlockNumber}`);
        } else {
          this.logger.info(`Updated last scanned block from ${lastScannedBlockNumber} to ${currentBlockNumber}`);
        }
      } else {
        this.logger.warn(`No update performed. Current block ${lastScannedBlockNumber} not found in database.`);
      }
    } catch (error) {
      this.logger.error(`Error updating last scanned block to ${currentBlockNumber}:`, {
        error: error instanceof Error ? { message: error.message } : { message: String(error) },
      });
    }
  }

  /**
   * Update Deposit btc transaction status
   * @param {string} clientTxId - Transaction id
   * @param {string} status - New status
   * @returns {Promise<void>}
   * @private
   */
  private async updateDepositBtcTxStatus(clientTxId: string, status: string): Promise<void> {
    try {
      await DBHelper.queryMysql("UPDATE t_deposit_btc_txs SET status = ?" + " WHERE tx_id = ?", [status, clientTxId]);
      this.logger.info(`Updated deposit cross-chain transaction status: ${clientTxId} -> ${status}`);
    } catch (error) {
      this.logger.error(`Error updating deposit cross-chain transaction status for ${clientTxId}:`, error);
    }
  }

  /**
   * Insert a new withdrawal transaction
   * @param {EventData} eventData - Object containing transaction details
   * @param {"principal" | "reward"} type - The type of withdrawal
   * @param {Status} status - The status of the transaction
   * @returns {Promise<void>}
   * @private
   */
  private async insertWithdrawalTxs(eventData: EventData, type: "principal" | "reward", status: Status): Promise<void> {
    try {
      // First insertion: t_withdraw_imua_txs table
      const insertImuaResult = await DBHelper.queryMysql(
        "INSERT INTO t_withdraw_imua_txs (nonce, tx_id, from_chain, to_chain, from_address, to_address, amount, fee, tx_time, type, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
          eventData.requestId,
          eventData.txId,
          ClientChain.IMUA,
          ClientChain.BTC,
          btcConfig.VAULT_ADDRESS,
          eventData.withdrawerClientChainAddr,
          eventData.amount,
          0, // Fixed fee value
          new Date(Number(eventData.txTime) * 1000), // Convert timestamp to milliseconds
          type,
          status,
        ],
      );

      // Second insertion: t_withdraw_btc_txs table
      const btcStatus = status === Status.Success ? Status.Processing : status;
      const insertBtcResult = await DBHelper.queryMysql(
        "INSERT INTO t_withdraw_btc_txs (nonce, status, type) VALUES (?, ?, ?)",
        [
          eventData.requestId, // Same nonce value as IMUA table
          btcStatus,
          type,
        ],
      );

      // Unified logging for both operations
      this.logger.info(`Successfully inserted both withdrawal records`, {
        requestId: eventData.requestId,
        insertImuaResult: insertBtcResult.affectedRows,
        insertBtcResult: insertBtcResult.affectedRows,
      });
    } catch (error: any) {
      // Identify which table caused the failure
      const errorTarget = error.sql?.includes("t_withdraw_imua_txs") ? "IMUA table" : "BTC table";

      // Detailed error logging
      this.logger.error(`Partial insertion failure in ${errorTarget}`, {
        requestId: eventData.requestId,
        error: error.message, // Error description
      });
    }
  }

  /**
   * Gets the outboundNonce for a given client chain ID
   * @private
   * @param {number} clientChainId - The client chain ID to get the outboundNonce for
   * @returns {Promise<number>} The current outboundNonce
   * @throws {Error} If the nonce retrieval fails
   */
  private async getOutboundNonce(clientChainId: number): Promise<number> {
    try {
      return await this.utxoContract.outboundNonce(clientChainId);
    } catch (error) {
      this.logger.error("Error getting outbound nonce:", {
        clientChainId,
        error,
      });
      throw new Error("Failed to get outbound nonce");
    }
  }

  /**
   * Checks if an IMUA transaction has been processed by comparing nonces
   * @private
   * @param {string} requestId - The transaction request ID to check
   * @param {number} clientChainId - The destination client chain ID
   * @returns {Promise<boolean>} True if transaction has been processed
   */
  private async isTransactionProcessed(requestId: string, clientChainId: number): Promise<boolean> {
    try {
      // Get current nonce and convert both values to BigInt for comparison
      const currentNonce = await this.getOutboundNonce(clientChainId);
      const currentNonceBigInt = BigInt(currentNonce);
      const requestIdBigInt = BigInt(requestId);

      // Transaction is processed if current nonce is >= requestId
      return currentNonceBigInt >= requestIdBigInt;
    } catch (error) {
      this.logger.error("Error checking transaction status:", {
        requestId,
        clientChainId,
        error,
      });
      return false;
    }
  }

  /**
   * Update withdrawal status
   * @param {EventData} eventData - Object containing transaction details
   * @param {"principal" | "reward"} type - The type of withdrawal
   * @returns {Promise<void>}
   * @private
   */
  private async updateWithdrawalStatus(eventData: EventData, type: "principal" | "reward"): Promise<void> {
    try {
      const result = await DBHelper.queryMysql(
        "UPDATE t_withdraw_imua_txs SET status = ?, updated_at = NOW() WHERE withdrawer = ? AND type = ?",
        [Status.Processing, eventData.withdrawerClientChainAddr, type],
      );
      this.logger.info(`Successfully updated ${type} withdrawal status`, {
        withdrawerClientChainAddr: eventData.withdrawerClientChainAddr,
        type: type,
        affectedRows: result.affectedRows,
      });
    } catch (error) {
      this.logger.error(`Error updating ${type} withdrawal status`, {
        withdrawerClientChainAddr: eventData.withdrawerClientChainAddr,
        type: type,
        error: error,
      });
    }
  }

  /**
   * Converts a LogDescription object into an EventLog object.
   *
   * @param {ethers.LogDescription} parsedLog - The log description object to convert.
   * @param {ethers.Interface} contractInterface - The contract interface associated with the event.
   * @param {string} txHash - The transaction hash associated with the event.
   * @returns {ethers.EventLog} The converted EventLog object containing the necessary event details.
   * @private
   */
  private convertToEventLog(
    parsedLog: ethers.LogDescription,
    contractInterface: ethers.Interface,
    txHash: string,
  ): ethers.EventLog {
    const eventLog: Partial<ethers.EventLog> = {
      ...parsedLog, // Spread the properties of LogDescription
      interface: contractInterface,
      args: parsedLog.args,
      eventName: parsedLog.name,
      eventSignature: parsedLog.signature,
      transactionHash: txHash,
      //Optionally, add other properties if available
      //...
    };

    // Use type assertion
    return eventLog as ethers.EventLog;
  }

  /**
   * Handle parsed log
   * @param {ethers.LogDescription} parsedLog - The parsed log description
   * @param {string} txHash - The transaction hash
   * @param {number} txTime - The transaction time
   * @returns {Promise<void>}
   * @private
   */
  private async handleParsedLog(parsedLog: ethers.LogDescription, txHash: string, txTime: number): Promise<void> {
    const eventLog = this.convertToEventLog(parsedLog, this.utxoContract.interface, txHash);

    // Call the function that requires an EventLog type parameter
    await this.processEvent(eventLog, txTime);
  }

  /**
   * Process an event
   * @param {ethers.EventLog} event - The event to process
   * @param {number} txTime - The transaction time
   * @returns {Promise<void>}
   * @private
   */
  private async processEvent(event: ethers.EventLog, txTime: number): Promise<void> {
    // Combine args and transactionHash into a single array
    const args = [...Array.from(event.args), event.transactionHash, txTime] as any[];

    switch (event.eventName) {
      case this.DEPOSIT_COMPLETED_EVENT:
        await this.handleDepositCompletedEvent(...args);
        break;
      case this.WITHDRAW_REWARD_REQUESTED_EVENT:
        await this.handleWithdrawRewardRequestedEvent(...args);
        break;
      case this.WITHDRAW_PRINCIPAL_REQUESTED_EVENT:
        await this.handleWithdrawPrincipalRequestedEvent(...args);
        break;
      case this.PEG_OUT_PROCESSED_EVENT:
        await this.handlePegOutProcessedEvent(...args);
        break;
      case this.PEG_OUT_PROCESSING_EVENT:
        await this.handlePegOutProcessingEvent(...args);
        break;
      case this.TRANSACTION_EXPIRED_EVENT:
        await this.handleTransactionExpiredEvent(...args);
        break;
      case this.PROOF_SUBMITTED_EVENT:
        await this.handleProofSubmittedEvent(...args);
        break;
      default:
        // Log a warning for unknown events
        this.logger.warn(`Unknown event: ${event.eventName}`);
    }
  }
}

// Start the monitoring service
// Only start the service when this file is executed directly (e.g. via ts-node),
// so importing the module in tests does not spawn background loops/timers.
if (require.main === module) {
  const monitorService = new MonitorImuaSrv(300, 60000, 10000);
  monitorService.start().catch((error) => {
    const logger = createLogger({
      serviceName: "imuasrv",
      logDir: "logs/imuasrv",
      level: "error",
    });
    logger.error("Fatal error in Imua Monitor Service:", { error });
    process.exit(1);
  });
}
