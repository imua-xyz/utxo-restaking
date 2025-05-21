import { ethers } from "ethers";
import { createLogger } from "../utils/logger";
import { DBHelper } from "../utils/dbhelper";
import { btcConfig, imuaChainConfig } from "../config/config";
import { SignatureImuaSrv } from "./signature.imua";
import { execBtcPrincipalTransaction, execBtcRewardTransaction } from "../cubist/transaction";
import { ClientChain, ClientChainId, CrossChainTx, StakeMsg, Status } from "../types/crossChainTxTypes";
import utxoGatewayABI from "../abi/utxogateway.json";
import { parseClientAccount } from "../utils/bitcoinAddress";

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
  private utxoContract: ethers.Contract;
  private signatureImuaSrv: SignatureImuaSrv;
  private timer: NodeJS.Timeout | null = null;
  private isMonitoringActive = true;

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

    // Initialize Imua provider and contract
    this.imuaProvider = new ethers.JsonRpcProvider(imuaChainConfig.IMUA_RPC);
    this.utxoContract = new ethers.Contract(imuaChainConfig.CONTRACT_ADDRESS, utxoGatewayABI, this.imuaProvider);
    this.signatureImuaSrv = new SignatureImuaSrv(true);

    // Check witness authorization
    this.checkWitnessAuthorization().catch((error) => {
      this.logger.error("Witness authorization check failed:", { error });
      process.exit(1);
    });

    this.setupSignalHandlers();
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
    this.logger.info("Starting CrossChainTxSrv");
    this.runProcessing()
      .then(() => {
        this.logger.info("CrossChainTxSrv started successfully");
      })
      .catch((error) => {
        this.logger.error("Error starting CrossChainTxSrv:", { error });
      });
  }

  /**
   * Runs the main processing loop for transactions.
   * @private
   */
  private async runProcessing(): Promise<void> {
    if (!this.isMonitoringActive) return;
    try {
      // Process pending transactions in parallel
      const results = await Promise.allSettled([
        this.processWithTimeout(this.processDepositPendingTransactions.bind(this), "deposit"),
        this.processWithTimeout(this.processWithdrawPendingTransactions.bind(this), "withdraw"),
        this.processWithTimeout(this.processSuccessfulWithdraws.bind(this), "withdraw"),
      ]);

      // Log any errors that occurred
      results.forEach((result, index) => {
        if (result.status === "rejected") {
          const processName = index === 0 ? "deposit" : "withdraw";
          this.logger.error(`Error in ${processName} processing:`, { error: result.reason });
        }
      });

      // Schedule the next run with the normal interval
      setTimeout(this.runProcessing.bind(this), this.okInterval);
    } catch (ex) {
      this.logger.error("Unexpected error during processing:", { error: ex });
      // Schedule the next run with an error interval
      setTimeout(this.runProcessing.bind(this), this.errInterval);
    }
  }

  /**
   * Processes a function with a timeout.
   * @private
   * @param {Function} processFn - The function to process
   * @param {string} processName - The name of the process for logging
   */
  private async processWithTimeout(processFn: () => Promise<void>, processName: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`${processName} process timeout`));
      }, this.timeoutSecond * 1000);

      processFn()
        .then(() => {
          clearTimeout(timer);
          resolve();
        })
        .catch((error) => {
          clearTimeout(timer);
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
      // Cache all pending stake messages first
      const nextNonce = BigInt(await this.utxoContract.nextInboundNonce(ClientChainId.BTC));
      if (nextNonce < 1) {
        this.logger.error("next nonce is less than 1");
        throw new Error("next nonce is less than 1");
      }
      const pendingTxs = await this.getDepositPendingTransactions(nextNonce - BigInt(1));
      pendingTxs.forEach((tx) => {
        this.logger.info(`Pending transaction: ${tx.txTag}, nonce: ${tx.nonce}`);
      });
      if (pendingTxs.length === 0) return;

      while (true) {
        // Get latest nonce from contract
        const nextNonce = BigInt(await this.utxoContract.nextInboundNonce(ClientChainId.BTC));
        this.logger.info(`Next nonce to be processed: ${nextNonce}`);

        // Find matching stake message
        const txToProcess = pendingTxs.find((tx) => BigInt(tx.nonce) === nextNonce);
        if (!txToProcess) {
          this.logger.info(`No more messages to process for current nonce: ${nextNonce}`);
          // No more messages to process for current nonce
          break;
        }
        this.logger.info(`Processing transaction: ${txToProcess.txTag}, nonce: ${txToProcess.nonce}`);

        let attempts = 0;
        const retryDelay = 5000; // 5 seconds

        while (true) {
          try {
            // Try to process the stake message
            await this.processDepositTransaction(txToProcess);
            const newNextNonce = await this.utxoContract.nextInboundNonce(ClientChainId.BTC);
            if (newNextNonce <= nextNonce) {
              throw new Error(
                `Stake message not processed: new next nonce still ${newNextNonce}, expected > ${nextNonce + BigInt(1)}`,
              );
            }
            await this.updateTransactionStatus(txToProcess.txTag, Status.Success, "deposit", "btc");
            break; // Success, move to next message
          } catch (error) {
            attempts++;
            this.logger.warn(`Failed to process stake message for nonce ${nextNonce}, attempt ${attempts}:`, error);

            // Check if someone else processed it
            const newNonce = await this.utxoContract.nextInboundNonce(ClientChainId.BTC);
            if (newNonce > nextNonce) {
              this.logger.info(`Nonce ${nextNonce} was processed by another witness`);
              break; // Move to next message
            }

            // Wait before retry
            await new Promise((resolve) => setTimeout(resolve, retryDelay));
          }
        }
      }
    } catch (error) {
      this.logger.error("Error in processPendingStakeMessages:", error);
      throw error;
    }
  }

  /**
   * Processes all pending withdraw transactions.
   * @private
   */
  private async processWithdrawPendingTransactions(): Promise<void> {
    const pendingTxs = await this.getWithdrawPendingTransactions();
    pendingTxs.sort((a, b) => a.txTime.getTime() - b.txTime.getTime());
    for (const tx of pendingTxs) {
      await this.processWithdrawTransaction(tx);
    }
  }

  /**
   * Retrieves all pending deposit transactions to the vault address from the database, after the target nonce.
   * @private
   * @returns {Promise<CrossChainTx[]>} Array of pending deposit transactions to the vault
   */
  private async getDepositPendingTransactions(targetNonce: bigint): Promise<CrossChainTx[]> {
    try {
      const sql = `
        SELECT *
        FROM t_deposit_btc_txs
        WHERE nonce > ?
        ORDER BY nonce ASC
      `;

      const params = [targetNonce];
      const rows = await DBHelper.queryMysql(sql, params);
      return this.mapDbRowsToDepositTx(rows);
    } catch (error) {
      this.logger.error("Error getDepositPendingTransactions:", {
        error,
        targetNonce,
      });
      return [];
    }
  }

  /**
   * Retrieves all pending withdraw transactions from the vault address in the database.
   * @private
   * @returns {Promise<CrossChainTx[]>} Array of pending withdraw transactions from the vault
   */
  private async getWithdrawPendingTransactions(): Promise<CrossChainTx[]> {
    try {
      // SQL query to select pending transactions sent from the vault address
      const sql = `
      SELECT *
      FROM t_withdraw_imua_txs
      WHERE status = ?
      AND from_address = ?
    `;

      const params = [Status.Pending, btcConfig.VAULT_ADDRESS];
      const rows = await DBHelper.queryMysql(sql, params);
      return this.mapDbRowsToWithdrawTx(rows);
    } catch (error) {
      this.logger.error("Error getWithdrawPendingTransactions from vault:", { error });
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
      txTag: row.tx_tag, // Map tx_tag to txTag
      txId: row.tx_id, // Map tx_id to txId
      vout: row.vout, // Directly assign vout
      fromChain: row.from_chain, // Map from_chain to fromChain
      toChain: row.to_chain, // Map to_chain to toChain
      fromAddress: row.from_address, // Map from_address to fromAddress
      toAddress: row.to_address, // Map to_address to toAddress
      vaultAddress: row.vault_address, // Map vault_address to vaultAddress
      amount: row.amount, // Directly assign amount
      fee: row.fee, // Directly assign fee
      txTime: new Date(row.tx_time), // Ensure tx_time is converted to Date object
      status: row.status, // Directly assign status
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
      txTag: row.tx_tag, // Map tx_tag to txTag
      txId: row.tx_id, // Map tx_id to txId
      fromChain: row.from_chain, // Map from_chain to fromChain
      toChain: row.to_chain, // Map to_chain to toChain
      fromAddress: row.from_address, // Map from_address to fromAddress
      toAddress: row.to_address, // Map to_address to toAddress
      vaultAddress: row.vault_address, // Map vault_address to vaultAddress
      amount: row.amount, // Directly assign amount
      fee: row.fee, // Directly assign fee
      txTime: new Date(row.tx_time), // Ensure tx_time is converted to Date object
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
    const {clientAccountId, clientAccountType} = parseClientAccount(tx.fromAddress);
    return {
      clientChainId: ClientChainId[tx.fromChain],
      clientTxId: tx.txId,
      nonce: Number(tx.nonce),
      clientAccountId: clientAccountId,
      clientAccountType: clientAccountType,
      imuachainAddress: tx.toAddress.toLowerCase(),
      operator: "",
      amount: tx.amount,
    };
  }

  /**
   * Processes a single deposit transaction.
   * @private
   * @param {CrossChainTx} tx - The deposit transaction to process
   */
  private async processDepositTransaction(tx: CrossChainTx): Promise<void> {
    this.logger.info("Processing deposit transaction:", { txTag: tx.txTag });

    try {
      if (ClientChain[tx.fromChain] === ClientChain.BTC && ClientChain[tx.toChain] === ClientChain.IMUA) {
        await this.processBtcToImua(tx);
        this.logger.info("Deposit transaction is processing:", { txTag: tx.txTag });
      } else {
        this.logger.error(`Unsupported chain combination for deposit: ${tx.fromChain} to ${tx.toChain}`);
        // await this.updateTransactionStatus(tx.txTag, Status.Failed, "deposit", "btc");
      }
    } catch (error) {
      this.logger.error("Error processing deposit transaction:", { txTag: tx.txTag, error });
      // await this.updateTransactionStatus(tx.txTag, Status.Failed, "deposit", "btc");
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
   * Processes a single withdraw transaction.
   * @private
   * @param {CrossChainTx} tx - The withdrawal transaction to process
   */
  private async processWithdrawTransaction(tx: CrossChainTx): Promise<void> {
    this.logger.info("Enter processWithdrawTransaction:", { txTag: tx.txTag });

    try {
      if (tx.fromChain === ClientChain.IMUA && tx.toChain === ClientChain.BTC) {
        await this.processImuaToBtc(tx);
        this.logger.info("processWithdrawTransaction is processing:", { txTag: tx.txTag });
      } else {
        this.logger.error(`Unsupported chain combination for withdraw: ${tx.fromChain} to ${tx.toChain}`);
      }
    } catch (error) {
      this.logger.error("Error in processWithdrawTransaction:", {
        txTag: tx.txTag,
        error: error instanceof Error ? { message: error.message, stack: error.stack } : { message: String(error) },
      });

      await this.updateTransactionStatus(tx.txTag, Status.Failed, "withdraw", "imua");
    }
  }

  /**
   * Processes a BTC to IMUA transaction.
   * @private
   * @param {CrossChainTx} tx - The transaction to process
   */
  private async processBtcToImua(tx: CrossChainTx): Promise<void> {
    this.logger.info("Processing BTC to IMUA transaction:", { txTag: tx.txTag });

    const btcTxVerified = await this.verifyBtcTransaction(tx);
    if (!btcTxVerified) {
      this.logger.warn("BTC transaction verification failed", { txTag: tx.txTag });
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
    this.logger.info("Processing IMUA to BTC transaction:", { txTag: tx.txTag });
    const isImuaTxNonceValid = await this.verifyImuaTxNonce(tx);
    if (!isImuaTxNonceValid) {
      throw new Error(`IMUA transaction nonce verification failed for txTag: ${tx.txTag}`);
    }

    try {
      // First process the PegOut request
      await this.processNextPegOutRequest(tx.toChain, Number(tx.txTag));

      // If processNextPegOutRequest succeeds, proceed with BTC transaction
      await this.sendBtcTransaction(tx);
    } catch (error) {
      this.logger.error("Error in processImuaToBtc:", {
        txTag: tx.txTag,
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
    this.logger.info("Verifying BTC transaction:", { txTag: tx.txTag });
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
    this.logger.info("Verifying IMUA tx nonce:", { txTag: tx.txTag });
    try {
      const currentNonce = await this.getOutboundNonce(tx.toChain);
      const expectedNonce = BigInt(currentNonce) + BigInt(1);
      const actualNonce = BigInt(tx.txTag);

      const isNonceValid = expectedNonce === actualNonce;
      if (!isNonceValid) {
        this.logger.warn("Nonce mismatch:", {
          txTag: tx.txTag,
          expectedNonce: expectedNonce.toString(),
          actualNonce: actualNonce.toString(),
        });
      }

      return isNonceValid;
    } catch (error) {
      this.logger.error("Failed to verify tx nonce:", {
        txTag: tx.txTag,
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
    this.logger.info("Sending IMUA transaction:", { txTag: tx.txTag });

    try {
      // 1. Prepare the transaction data
      const data = await this.prepareDepositTransactionData(tx);
      const fromAddress = this.signatureImuaSrv.getLocalWallet()?.address;
      const toAddress = this.utxoContract.target;

      // 2. Estimate gas
      const gasEstimate = await this.imuaProvider.estimateGas({
        from: fromAddress,
        to: toAddress,
        data: data,
      });

      // 3. Get the current gas price
      const currentGasPrice = (await this.imuaProvider.getFeeData()).gasPrice;

      // 4. Prepare the transaction object
      const txObject = {
        from: fromAddress,
        to: toAddress,
        data: data,
        gasLimit: gasEstimate,
        gasPrice: currentGasPrice,
      };

      // 5. Sign the transaction
      const signedTx = await this.signatureImuaSrv.signTransaction(txObject);
      this.logger.info("sendImuaTransaction: signTransaction successfully ", signedTx);

      // 6. Send the transaction
      // TODO: anvil doesn't support broadcastTransaction method now.
      // refer to https://github.com/foundry-rs/foundry/issues/6951.

      // const txResponse = await this.imuaProvider.broadcastTransaction(signedTx);
      const txResponse = await this.signatureImuaSrv.sendTransaction(txObject); // for test.

      // 7. update db status.
      await this.updateTransactionStatus(tx.txTag, Status.Processing, "deposit", "btc");

      // 8. Wait for the transaction to be mined
      const receipt = await txResponse.wait();

      // Check if transaction was successful
      if (!receipt || !receipt.status) {
        throw new Error("Transaction failed");
      }

      // 9. Store imua transaction in db
      await this.storeImuaTransaction(tx.txTag, tx.nonce, receipt!, data);

      this.logger.info("sendImuaTransaction: sent successfully:", { txTag: tx.txTag, txHash: receipt?.hash });
    } catch (error) {
      this.logger.error("Error sending Deposit IMUA transaction:", {
        txTag: tx.txTag,
        error: {
          message: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
        },
      });

      throw error;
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
    this.logger.info("Initiating BTC withdrawal transaction:", { imuaWithdrawNonce: tx.nonce, imuaTxId: tx.txId });
    try {
      // Execute the transaction directly
      const broadcastTxId = await this.executeBtcTransaction(tx);

      // Store transaction details
      await Promise.all([
        this.storeBtcTransaction(String(tx.nonce), broadcastTxId, "principal"),
        this.updateTransactionStatus(tx.txTag, Status.Processing, "withdraw", "imua"),
      ]);

      this.logger.info("BTC transaction completed successfully:", {
        imuaWithdrawNonce: tx.nonce,
        imuaTxId: tx.txId,
        btcTxId: broadcastTxId,
        status: Status.Processing,
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.logger.error("BTC withdrawal transaction failed:", {
        imuaWithdrawNonce: tx.nonce,
        imuaTxId: tx.txId,
        error: errorMessage,
        stack: error instanceof Error ? error.stack : undefined,
      });
      throw error;
    }
  }

  /**
   * Checks if address is Native SegWit
   * @param address Bitcoin address to check
   * @returns boolean indicating if address is Native SegWit
   */
  private isNativeSegWitAddress(address: string): boolean {
    return address.startsWith("bc1q") || address.startsWith("tb1q");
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
   * @param {string} txTag - The transaction tag
   * @param {ethers.TransactionReceipt} receipt - The transaction receipt
   * @param {string} data - The transaction data
   */
  private async storeImuaTransaction(
    txTag: string,
    nonce: bigint,
    receipt: ethers.TransactionReceipt,
    data: string,
  ): Promise<void> {
    try {
      const status = receipt.status === 1 ? Status.Success : receipt.status === 0 ? Status.Failed : Status.Processing;
      const sql = ` INSERT INTO t_deposit_imua_txs (tx_id, tx_tag,nonce, block_number, status, tx_data)
        VALUES (?, ?, ?, ?, ?, ?) `;
      const params = [receipt.hash, txTag, nonce, receipt.blockNumber, status, data];

      const results = await DBHelper.queryMysql(sql, params);
      this.logger.log("Imua transaction stored successfully:", results);
    } catch (error) {
      this.logger.error("Error storing imua transaction:", {
        txTag,
        error: {
          message: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
        },
      });
    }
  }

  /**
   * Stores a BTC transaction in the database.
   * @private
   * @param {string} nonce - The transaction  nonce
   * @param {string} btcTxId - The BTC transaction ID
   * @param {"principal" | "reward"} type - The type of transaction
   */
  private async storeBtcTransaction(nonce: string, btcTxId: string, type: "principal" | "reward"): Promise<void> {
    try {
      const sql = `INSERT INTO t_${type}_btc_txs (nonce, tx_id, type, status) VALUES (?, ?, ?, ?)`;
      const params = [nonce, btcTxId, type, Status.Processing];

      const results = await DBHelper.queryMysql(sql, params);

      this.logger.info("BTC transaction stored:", {
        nonce,
        btcTxId,
        type,
        insertId: results.insertId,
        affectedRows: results.affectedRows,
        warningStatus: results.warningStatus,
      });
    } catch (error) {
      this.logger.error("Error storing BTC transaction:", {
        nonce,
        btcTxId,
        type,
        error: {
          message: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
        },
      });

      throw error;
    }
  }

  /**
   * Retrieves the transaction IDs and nonce of successful withdraw transactions.
   * @private
   * @returns {Promise<Array<{ tx_id: string, nonce: string }>>} An array of objects containing tx_id and nonce of successful transactions. Returns an empty array if an error occurs.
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

      this.logger.info(
        `Retrieved ${results.length} withdraw transactions with BTC status '${btcStatus}' and IMUA status '${imuaStatus}'`,
      );

      return results.map((result: { tx_id: string; nonce: string }) => ({
        tx_id: result.tx_id,
        nonce: result.nonce,
      }));
    } catch (error) {
      this.logger.error("Error in getWithdrawTransactionsByStatus:", {
        message: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });

      return [];
    }
  }

  /**
   * Process a single PegOut request for a specific client chain and nonce
   * @param clientChain - The client chain object
   * @param requestId - The request nonce number
   */
  public async processNextPegOutRequest(clientChain: ClientChain, requestId: number): Promise<void> {
    try {
      const clientChainId = ClientChainId[clientChain];
      // Prepare contract call data for processNextPegOutRequest function
      const data = this.utxoContract.interface.encodeFunctionData("processNextPegOutRequest", [clientChainId]);

      // Get wallet address for transaction signing
      const fromAddress = this.signatureImuaSrv.getLocalWallet()?.address;
      const toAddress = this.utxoContract.target;

      // Estimate gas for the transaction
      const gasEstimate = await this.imuaProvider.estimateGas({
        from: fromAddress,
        to: toAddress,
        data: data,
      });

      // Get current gas price from network
      const feeData = await this.imuaProvider.getFeeData();
      const currentGasPrice = feeData.gasPrice;

      // Construct transaction object with all necessary parameters
      const txObject = {
        from: fromAddress,
        to: toAddress,
        data: data,
        gasLimit: gasEstimate,
        gasPrice: currentGasPrice,
      };

      this.logger.info("Processing processNextPegOutRequest:", {
        clientChainId,
        requestId,
        fromAddress,
        contractAddress: toAddress,
      });

      // Sign the transaction with the local wallet
      const signedTx = await this.signatureImuaSrv.signTransaction(txObject);
      this.logger.debug("Transaction signed successfully", {
        signedTx: signedTx,
        requestId,
      });

      // Broadcast the signed transaction to the network
      const txResponse = await this.signatureImuaSrv.sendTransaction(txObject);

      // Wait for transaction confirmation
      const receipt = await txResponse.wait();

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
        if (requestId !== processedRequest.requestNonce) {
          this.logger.error("Request nonce mismatch:", {
            expectedRequestId: requestId,
            actualRequestNonce: processedRequest.requestNonce,
            clientChainId,
            txHash: receipt!.hash,
          });
          throw new Error(`Request nonce mismatch: expected ${requestId}, got ${processedRequest.requestNonce}`);
        }

        // Log successful processing of the request
        this.logger.info("processNextPegOutRequest successfully:", {
          clientChainId,
          requestNonce: processedRequest.requestNonce,
          requester: processedRequest.requester,
          clientAddress: processedRequest.clientAddress,
          amount: processedRequest.amount.toString(),
          withdrawType: processedRequest.withdrawType,
          txHash: receipt!.hash,
        });
      } else {
        throw new Error("PegOutRequestProcessing event not found in transaction receipt");
      }
    } catch (error) {
      // Handle specific error cases with appropriate logging
      if (error instanceof Error) {
        if (error.message.includes("RequestAlreadyProcessed")) {
          this.logger.warn("Request already processed", {
            clientChainId: ClientChainId[clientChain],
            requestId,
          });
        }
        if (error.message.includes("RequestNotFound")) {
          this.logger.error("No pending request found", {
            clientChainId: ClientChainId[clientChain],
            requestId,
          });
        }
        // Handle request nonce mismatch error specifically
        if (error.message.includes("Request nonce mismatch")) {
          this.logger.error("Request nonce mismatch error", {
            clientChainId: ClientChainId[clientChain],
            requestId,
            error: error.message,
          });
        }
      }

      // Log general error information
      this.logger.error("Error in processNextPegOutRequest:", {
        clientChainId: ClientChainId[clientChain],
        requestId,
        error: error instanceof Error ? error.message : "Unknown error",
      });
      throw error;
    }
  }
  /**
   * Processes successful withdraw transactions by calling the smart contract's processPegOut function.
   * @returns {Promise<void>}
   */
  public async processSuccessfulWithdraws(): Promise<void> {
    try {
      const transactions = await this.getWithdrawTransactionsByStatus();
      for (const tx of transactions) {
        try {
          const clientChainId = ClientChainId[ClientChain.BTC];
          const requestNonce = Number(tx.nonce);
          const bytes32BtcTxId = ethers.getBytes(`0x${tx.tx_id.toLowerCase()}`);

          // Prepare the transaction data
          const data = this.utxoContract.interface.encodeFunctionData("markPegOutRequestProcessed", [
            clientChainId,
            requestNonce,
            bytes32BtcTxId,
          ]);

          const fromAddress = this.signatureImuaSrv.getLocalWallet()?.address;
          const toAddress = this.utxoContract.target;

          // Estimate gas
          const gasEstimate = await this.imuaProvider.estimateGas({
            from: fromAddress,
            to: toAddress,
            data: data,
          });

          // Get the current gas price
          const currentGasPrice = (await this.imuaProvider.getFeeData()).gasPrice;

          // Prepare the transaction object
          const txObject = {
            from: fromAddress,
            to: toAddress,
            data: data,
            gasLimit: gasEstimate,
            gasPrice: currentGasPrice,
          };

          // Sign the transaction
          const signedTx = await this.signatureImuaSrv.signTransaction(txObject);
          this.logger.info("processSuccessfulWithdraws: signTransaction successfully ", signedTx);

          // Send the transaction
          const txResponse = await this.signatureImuaSrv.sendTransaction(txObject);

          // Wait for the transaction to be mined
          const receipt = await txResponse.wait();
          // Check if transaction was successful
          if (!receipt || receipt.status === 0) {
            throw new Error("processSuccessfulWithdraws:" + " markPegOutRequestProcessed Transaction failed");
          }

          // Update the transaction status in the database
          await this.updateTxStatusByNonce(tx.nonce, Status.Success, "withdraw", "imua");

          this.logger.info("processSuccessfulWithdraws: processed successfully:", {
            txTag: tx.nonce,
            txHash: receipt?.hash,
          });
        } catch (error) {
          this.logger.error("Error in processSuccessfulWithdraws:", {
            txTag: tx.nonce,
            error: {
              message: error instanceof Error ? error.message : String(error),
              stack: error instanceof Error ? error.stack : undefined,
            },
          });
        }
      }
    } catch (error) {
      this.logger.error("Error in processSuccessfulWithdraws:", {
        message: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
    }
  }

  /**
   * Updates the status of a transaction in the database.
   *
   * @param {string} nonce - The unique identifier of the transaction requested/processed
   * @param {Status} status - The new status to be set for the transaction.
   * @param {"deposit" | "withdraw"} type - The type of the transaction (deposit or withdraw).
   * @param {"btc" | "imua"} chain - The blockchain on which the transaction
   * occurred (btc or imua).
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

      this.logger.info("Transaction status updated:", {
        nonce,
        status,
        tableName,
        affectedRows: results.affectedRows,
        changedRows: results.changedRows,
        info: results.info,
      });
    } catch (error) {
      this.logger.error("Error updateTxStatusByNonce:", {
        nonce,
        status,
        tableName,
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
   * @param {string} txTag - The unique identifier of the transaction.
   * @param {Status} status - The new status to be set for the transaction.
   * @param {"deposit" | "withdraw"} type - The type of the transaction (deposit or withdraw).
   * @param {"btc" | "imua"} chain - The blockchain on which the transaction occurred (btc or imua).
   * @returns {Promise<void>} A promise that resolves when the update is complete.
   * @throws {Error} If there's an error during the database update.
   */
  private async updateTransactionStatus(
    txTag: string,
    status: Status,
    type: "deposit" | "withdraw",
    chain: "btc" | "imua",
  ): Promise<void> {
    const tableName = `t_${type}_${chain}_txs`;
    try {
      const sql = `UPDATE ${tableName} SET status = ? WHERE tx_tag = ?`;
      const params = [status, txTag];

      const results = await DBHelper.queryMysql(sql, params);

      this.logger.info("Transaction status updated:", {
        txTag,
        status,
        tableName,
        affectedRows: results.affectedRows,
        changedRows: results.changedRows,
        info: results.info,
      });
    } catch (error) {
      this.logger.error("Error updateTransactionStatus:", {
        txTag,
        status,
        tableName,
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
   * @param {string} txTag - The transaction tag
   * @param {"deposit" | "withdraw"} type - The type of transaction
   * @param {"btc" | "imua"} chain - The blockchain for the transaction
   * @returns {Promise<Status>} The status of the transaction
   */
  public async getTransactionStatus(
    txTag: string,
    type: "deposit" | "withdraw",
    chain: "btc" | "imua",
  ): Promise<Status> {
    try {
      const sql = `SELECT status FROM t_${type}_${chain}_txs WHERE tx_tag = ?`;
      const params = [txTag];

      const results = await DBHelper.queryMysql(sql, params);
      if (results.length > 0) {
        return results[0].status;
      } else {
        this.logger.warn("Transaction not found:", { txTag, type, chain });
        return Promise.reject(new Error(`Transaction not found: txTag=${txTag}, type=${type}, chain=${chain}`));
      }
    } catch (error) {
      this.logger.error("Error getting transaction status:", {
        txTag,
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
   * Gets the details of a transaction.
   * @public
   * @param {string} txTag - The transaction tag
   * @param {"deposit" | "withdraw"} type - The type of transaction
   * @param {"btc" | "imua"} chain - The blockchain for the transaction
   * @returns {Promise<CrossChainTx | null>} The transaction details or null if not found
   */
  public async getTransactionDetails(
    txTag: string,
    type: "deposit" | "withdraw",
    chain: "btc" | "imua",
  ): Promise<CrossChainTx | null> {
    try {
      const sql = `SELECT * FROM t_${type}_${chain}_txs WHERE tx_tag = ?`;
      const params = [txTag];

      const results = await DBHelper.queryMysql(sql, params);
      if (results.length > 0) {
        return this.mapDbRowsToDepositTx(results)[0];
      } else {
        return null;
      }
    } catch (error) {
      this.logger.error("Error getting transaction details:", {
        txTag,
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
   * Gets recent transactions.
   * @public
   * @param {"deposit" | "withdraw"} type - The type of transactions to retrieve
   * @param {"btc" | "imua"} chain - The blockchain for the transactions
   * @param {number} limit - The maximum number of transactions to retrieve
   * @returns {Promise<CrossChainTx[]>} An array of recent transactions
   */
  public async getRecentTransactions(
    type: "deposit" | "withdraw",
    chain: "btc" | "imua",
    limit: number = 10,
  ): Promise<CrossChainTx[]> {
    try {
      const sql = `SELECT * FROM t_${type}_${chain}_txs ORDER BY tx_time DESC LIMIT ?`;
      const params = [limit];

      const results = await DBHelper.queryMysql(sql, params);
      return this.mapDbRowsToDepositTx(results);
    } catch (error) {
      this.logger.error("Error getting recent transactions:", {
        type,
        chain,
        limit,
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
   * @param {string} txTag - The transaction tag
   * @param {"deposit" | "withdraw"} type - The type of transaction
   * @param {"btc" | "imua"} chain - The blockchain for the transaction
   */
  public async retryFailedTransaction(
    txTag: string,
    type: "deposit" | "withdraw",
    chain: "btc" | "imua",
  ): Promise<void> {
    try {
      const tx = await this.getTransactionDetails(txTag, type, chain);
      if (!tx) {
        this.logger.warn("Transaction not found:", { txTag, type, chain });
        return Promise.reject(new Error(`Transaction not found: txTag=${txTag}, type=${type}, chain=${chain}`));
      }

      if (tx.status !== Status.Failed) {
        this.logger.error("Only failed transactions can be retried", { txTag, type, chain, status: tx.status });
        return Promise.reject(
          new Error(
            `Only failed transactions can be retried: txTag=${txTag}, type=${type}, chain=${chain}, status=${tx.status}`,
          ),
        );
      }

      await this.updateTransactionStatus(txTag, Status.Pending, type, chain);
      this.logger.info("Failed transaction set to retry:", { txTag, type, chain });

      // Trigger immediate processing
      if (type === "deposit") {
        await this.processDepositTransaction(tx);
      } else {
        await this.processWithdrawTransaction(tx);
      }
    } catch (error) {
      this.logger.error("Error retrying failed transaction:", {
        txTag,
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
   * Cancels a pending or processing transaction.
   * @public
   * @param {string} txTag - The transaction tag
   * @param {"deposit" | "withdraw"} type - The type of transaction
   * @param {"btc" | "imua"} chain - The blockchain for the transaction
   */
  public async cancelTransaction(txTag: string, type: "deposit" | "withdraw", chain: "btc" | "imua"): Promise<void> {
    try {
      const tx = await this.getTransactionDetails(txTag, type, chain);
      if (!tx) {
        this.logger.warn("Transaction not found:", { txTag, type, chain });
        return Promise.reject(new Error(`Transaction not found: txTag=${txTag}, type=${type}, chain=${chain}`));
      }

      if (tx.status !== Status.Pending && tx.status !== Status.Processing) {
        this.logger.error("Only pending or processing transactions can be cancelled", {
          txTag,
          type,
          chain,
          status: tx.status,
        });
        return Promise.reject(
          new Error(
            `Only pending or processing transactions can be cancelled: txTag=${txTag}, type=${type}, chain=${chain}, status=${tx.status}`,
          ),
        );
      }
      //TODO:Failed.
      await this.updateTransactionStatus(txTag, Status.Failed, type, chain);
      this.logger.info("Transaction cancelled successfully", { txTag, type, chain, previousStatus: tx.status });

      // Additional actions might be needed here, such as releasing any held funds or updating other related records
    } catch (error) {
      this.logger.error("Error cancelling transaction", {
        txTag,
        type,
        chain,
        error: {
          message: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
        },
      });

      throw new Error(`Failed to cancel transaction: txTag=${txTag}, type=${type}, chain=${chain}. Error: ${error}`);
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
  public async getTransactionsByStatus(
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

      // Close provider connection if it exists
      if (this.imuaProvider) {
        this.imuaProvider.destroy();
      }

      // Remove contract listeners if any
      if (this.utxoContract) {
        this.utxoContract.removeAllListeners();
      }

      this.logger.info("CrossChainTxSrv stopped successfully");

      // Add a small delay to ensure logs are written and connections are closed
      setTimeout(() => {
        process.exit(0);
      }, 1000);
    } catch (error) {
      this.logger.error("Error during shutdown:", error);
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
      throw new Error(`Witness address ${witnessAddr} is not authorized`);
    }

    this.logger.info("Witness authorization confirmed:", { address: witnessAddr });
  }
}

const crossChainTxSrv = new CrossChainTxSrv(300, 3000, 1000);
crossChainTxSrv.start();
