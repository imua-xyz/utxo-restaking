import superagent from "superagent";
import type { MempoolTx, Utxo } from "../utils/sigutil";
import logger from "../utils/proxyLogger";

interface ErrorResponse {
  status: number;
  response: {
    text: string;
    error?: {
      status: number;
      text: string;
      method: string;
      path: string;
    };
  };
}

interface BTCTransaction {
  txid: string;
  vin: any[];
  vout: any[];
  fee: bigint;
  status: {
    confirmed: boolean;
    block_height?: number;
    block_time?: number;
    txIndex?: number;
  };
}

interface ConfirmedBTCTransaction extends BTCTransaction {
  status: {
    confirmed: true;
    block_height: number;
    block_time: number;
    txIndex: number;
  };
}

const MAX_RETRIES = 3;
const RETRY_DELAY = 1000; // 1 second
// Sensitive: avoid logging raw tx/proof payloads; prefer identifiers and error summaries.

function withDefaultHeaders<T extends superagent.SuperAgentRequest>(req: T): T {
  return req
    .set("Accept", "application/json")
    .set("Accept-Encoding", "gzip, deflate")
    .set("User-Agent", "Mozilla/5.0 (compatible; Bitcoin-Fee-Client/1.0)")
    .set("Connection", "close");
}

function apiGet(url: string): superagent.SuperAgentRequest {
  return withDefaultHeaders(superagent.get(url));
}

function apiPost(url: string): superagent.SuperAgentRequest {
  return withDefaultHeaders(superagent.post(url));
}

/**
 * Posts a transaction to the specified base URL.
 *
 * @param {string} baseUrl - The base URL of the API endpoint.
 * @param {string} tx - The transaction data to be posted.
 * @returns {Promise<string>} A promise that resolves with the response body as a string.
 * @throws {Error} If the transaction posting fails, with detailed error information logged.
 *
 * @example
 * try {
 *   const result = await postTransaction('https://api.example.com', '0200000000...');
 *   logger.info("Transaction posted successfully", { result });
 * } catch (error) {
 *   logger.error("Failed to post transaction", { error: error.message });
 * }
 */
export async function postTransaction(baseUrl: string, tx: string): Promise<string> {
  try {
    const resp = await apiPost(`${baseUrl}/tx`).send(tx);
    return resp.text.toString();
  } catch (error) {
    let errorMessage: string;
    if (error instanceof Error) {
      const errorResponse = error as unknown as ErrorResponse;
      errorMessage = error.message;
      // Sensitive: error details may include endpoint metadata.
      logger.error("Transaction posting error", {
        status: errorResponse.status || "Unknown",
        message: errorMessage,
        stack: error.stack,
      });

      if (errorResponse.response && errorResponse.response.error) {
        const { status, text, method, path } = errorResponse.response.error;
        errorMessage = errorMessage + " " + text;
        // Sensitive: request path/method can reveal environment details.
        logger.error("Transaction posting response error", {
          status,
          text: errorMessage,
          method,
          path,
        });

        // Parse RPC error if present
        try {
          const rpcError = JSON.parse(text.split("sendrawtransaction RPC error: ")[1]);
          logger.error("Transaction posting RPC error", {
            code: rpcError.code,
            message: rpcError.message,
          });
        } catch (parseError) {
          // RPC error parsing failed, no additional handling
        }
      }
    } else {
      errorMessage = "Unknown error:";
    }

    throw new Error(`Failed to post transaction : ", ${errorMessage}`);
  }
}

/**
 * Fetches address information for a given address.
 *
 * @param {string} address - The address to fetch information for.
 * @param {string} baseUrl - The base URL of the API endpoint.
 * @returns {Promise<any>} A promise that resolves with the address information.
 * @throws {Error} If fetching address information fails.
 */
export async function getAddressInfo(address: string, baseUrl: string): Promise<any> {
  try {
    const resp = await apiGet(`${baseUrl}/address/${address}`);
    return resp.body;
  } catch (error) {
    // Sensitive: address data should only go through structured logs.
    logger.error("Error fetching address info", {
      address,
      error: error instanceof Error ? { message: error.message, stack: error.stack } : String(error),
    });
    throw new Error("Failed to fetch address info");
  }
}
/**
 * Fetches scripthash information for a given scripthash.
 *
 * @param {string} scripthash - The scripthash to fetch information for.
 * @param {string} baseUrl - The base URL of the API endpoint.
 * @returns {Promise<any>} A promise that resolves with the scripthash information.
 * @throws {Error} If fetching scripthash information fails.
 */
export async function getScripthashInfo(scripthash: string, baseUrl: string): Promise<any> {
  try {
    const resp = await apiGet(`${baseUrl}/scripthash/${scripthash}`);
    return resp.body;
  } catch (error) {
    // Sensitive: scripthash should only go through structured logs.
    logger.error("Error fetching scripthash info", {
      scripthash,
      error: error instanceof Error ? { message: error.message, stack: error.stack } : String(error),
    });
    throw new Error("Failed to fetch scripthash info");
  }
}

/**
 * Fetches transactions for a given address with retry mechanism
 * @param {string} address - The address to fetch transactions for
 * @param {string} baseUrl - The base URL of the API
 * @returns {Promise<any[]>} A promise that resolves to an array of transactions
 * @throws {Error} If fetching transactions fails after all retry attempts
 */
export async function getAddressTxs(address: string, baseUrl: string): Promise<any[]> {
  return retryOperation(async () => {
    const resp = await apiGet(`${baseUrl}/address/${address}/txs`).timeout({
      response: 5000, // Wait 5 seconds for the server to start sending
      deadline: 60000, // Allow 1 minute for the file to finish loading
    });
    return resp.body;
  });
}

/**
 * Fetches transactions for a given scripthash.
 *
 * @param {string} scripthash - The scripthash to fetch transactions for.
 * @param {string} baseUrl - The base URL of the API endpoint.
 * @returns {Promise<any[]>} A promise that resolves with an array of transactions.
 * @throws {Error} If fetching transactions fails.
 */
export async function getScripthashTxs(scripthash: string, baseUrl: string): Promise<any[]> {
  try {
    const resp = await apiGet(`${baseUrl}/scripthash/${scripthash}/txs`);
    return resp.body;
  } catch (error) {
    // Sensitive: scripthash should only go through structured logs.
    logger.error("Error fetching scripthash transactions", {
      scripthash,
      error: error instanceof Error ? { message: error.message, stack: error.stack } : String(error),
    });
    throw new Error("Failed to fetch transactions");
  }
}

/**
 * Fetches transaction history for a given address.
 *
 * @param {string} address - The address to fetch transaction history for.
 * @param {string} baseUrl - The base URL of the API endpoint.
 * @param {string} [lastSeenTxid] - The last seen transaction ID for pagination.
 * @returns {Promise<any>} A promise that resolves with the transaction history.
 * @throws {Error} If fetching transaction history fails.
 */
export async function getAddressTxHistory(address: string, baseUrl: string, lastSeenTxid?: string): Promise<any> {
  const endpoint = lastSeenTxid
    ? `${baseUrl}/address/${address}/txs/chain/${lastSeenTxid}`
    : `${baseUrl}/address/${address}/txs/chain`;

  try {
    const response = await apiGet(endpoint);
    return response.body;
  } catch (error) {
    // Sensitive: address data should only go through structured logs.
    logger.error("Error fetching transaction history", {
      address,
      error: error instanceof Error ? { message: error.message, stack: error.stack } : String(error),
    });
    throw new Error("Failed to fetch transaction history");
  }
}

/**
 * Fetches the current block height.
 *
 * @param {string} baseUrl - The base URL of the API endpoint.
 * @returns {Promise<number>} A promise that resolves with the current block height.
 * @throws {Error} If fetching block height fails.
 */
export async function getBlockHeight(baseUrl: string): Promise<number> {
  try {
    const response = await apiGet(`${baseUrl}/blocks/tip/height`);
    return parseInt(response.text);
  } catch (error) {
    logger.error("Error fetching block height", {
      error: error instanceof Error ? { message: error.message, stack: error.stack } : String(error),
    });
    throw new Error("Failed to fetch block height");
  }
}

/**
 * Fetches mempool transactions for a given address.
 *
 * @param {string} address - The address to fetch mempool transactions for.
 * @param {string} baseUrl - The base URL of the API endpoint.
 * @returns {Promise<MempoolTx[]>} A promise that resolves with an array of mempool transactions.
 * @throws {Error} If fetching mempool transactions fails.
 */
export async function getAddressMempoolTxs(address: string, baseUrl: string): Promise<MempoolTx[]> {
  try {
    const resp = await apiGet(`${baseUrl}/address/${address}/txs/mempool`);
    return resp.body;
  } catch (error) {
    // Sensitive: address data should only go through structured logs.
    logger.error("Error fetching mempool transactions for address", {
      address,
      error: error instanceof Error ? { message: error.message, stack: error.stack } : String(error),
    });
    throw new Error("Failed to fetch mempool transactions");
  }
}

/**
 * Fetches mempool transactions for a given scripthash.
 *
 * @param {string} scripthash - The scripthash to fetch mempool transactions for.
 * @param {string} baseUrl - The base URL of the API endpoint.
 * @returns {Promise<MempoolTx[]>} A promise that resolves with an array of mempool transactions.
 * @throws {Error} If fetching mempool transactions fails.
 */
export async function getScripthashMempoolTxs(scripthash: string, baseUrl: string): Promise<MempoolTx[]> {
  try {
    const resp = await apiGet(`${baseUrl}/scripthash/${scripthash}/txs/mempool`);
    return resp.body;
  } catch (error) {
    // Sensitive: scripthash should only go through structured logs.
    logger.error("Error fetching mempool transactions for scripthash", {
      scripthash,
      error: error instanceof Error ? { message: error.message, stack: error.stack } : String(error),
    });
    throw new Error("Failed to fetch mempool transactions");
  }
}

/**
 * Fetches the current fee rate.
 *
 * @param {string} baseUrl - The base URL of the API endpoint.
 * @param {string} [confirmationBlock="6"] - The number of blocks for confirmation.
 * @returns {Promise<number>} A promise that resolves with the current fee rate.
 * @throws {Error} If fetching fee rate fails.
 */
export async function getFeeRate(baseUrl: string, confirmationBlock: string = "6"): Promise<number> {
  try {
    const resp = await apiGet(`${baseUrl}/fee-estimates`);
    return parseFloat(resp.body[confirmationBlock] ?? "1");
  } catch (error) {
    logger.error("Error fetching fee rate", {
      error: error instanceof Error ? { message: error.message, stack: error.stack } : String(error),
    });
    throw new Error("Failed to fetch fee rate");
  }
}

/**
 * Fetches UTXOs for a given address.
 *
 * @param {string} addr - The address to fetch UTXOs for.
 * @param {string} baseUrl - The base URL of the API endpoint.
 * @returns {Promise<Utxo[]>} A promise that resolves with an array of UTXOs.
 * @throws {Error} If fetching UTXOs fails.
 */
export async function getUtxos(addr: string, baseUrl: string): Promise<Utxo[]> {
  const result: Utxo[] = [];
  try {
    const resp = await apiGet(`${baseUrl}/address/${addr}/utxo`);
    for (const utxo of resp.body) {
      if (utxo.status?.confirmed) {
        result.push({
          txid: utxo.txid,
          vout: utxo.vout,
          value: utxo.value,
          tx: utxo.txid,
        });
      }
    }
  } catch (error) {
    // Sensitive: address data should only go through structured logs.
    logger.error("Error fetching UTXOs for address", {
      address: addr,
      error: error instanceof Error ? { message: error.message, stack: error.stack } : String(error),
    });
    throw new Error("Failed to fetch UTXOs");
  }

  return result.sort((a, b) => b.value - a.value);
}

/**
 * Fetches UTXOs for a given scripthash.
 *
 * @param {string} scripthash - The scripthash to fetch UTXOs for.
 * @param {string} baseUrl - The base URL of the API endpoint.
 * @returns {Promise<Utxo[]>} A promise that resolves with an array of UTXOs.
 * @throws {Error} If fetching UTXOs fails.
 */
export async function getScripthashUtxos(scripthash: string, baseUrl: string): Promise<Utxo[]> {
  const result: Utxo[] = [];
  try {
    const resp = await apiGet(`${baseUrl}/scripthash/${scripthash}/utxo`);
    for (const utxo of resp.body) {
      if (utxo.status?.confirmed) {
        result.push({
          txid: utxo.txid,
          vout: utxo.vout,
          value: utxo.value,
          tx: utxo.txid,
        });
      }
    }
  } catch (error) {
    // Sensitive: scripthash should only go through structured logs.
    logger.error("Error fetching UTXOs for scripthash", {
      scripthash,
      error: error instanceof Error ? { message: error.message, stack: error.stack } : String(error),
    });
    throw new Error("Failed to fetch UTXOs");
  }

  return result.sort((a, b) => b.value - a.value);
}

/**
 * Fetches transaction details for a given transaction ID.
 *
 * @param {string} txid - The transaction ID to fetch details for.
 * @param {string} baseUrl - The base URL of the API endpoint.
 * @returns {Promise<any>} A promise that resolves with the transaction details.
 * @throws {Error} If fetching transaction details fails.
 */
export async function getTransactionDetails(txid: string, baseUrl: string): Promise<any> {
  let retries = 0;

  while (retries < MAX_RETRIES) {
    try {
      const resp = await apiGet(`${baseUrl}/tx/${txid}`).timeout({
        response: 5000, // Wait 5 seconds for the server to start sending
        deadline: 60000, // Allow 1 minute for the file to finish loading
      });
      return resp.body;
    } catch (error: any) {
      retries++;
      // Sensitive: txid should only go through structured logs.
      logger.warn("Attempt failed for txid", {
        attempt: retries,
        txid,
        error: error instanceof Error ? error.message : String(error),
      });

      if (retries >= MAX_RETRIES) {
        logger.error("All attempts failed for txid", {
          txid,
          error: error instanceof Error ? { message: error.message, stack: error.stack } : String(error),
        });
      }

      // Wait before retrying
      await delay(RETRY_DELAY * retries);
    }
  }
}

/**
 * Fetches the transaction index in its block using the merkle proof.
 *
 * @param {string} txid - The transaction ID to get the index for.
 * @param {string} baseUrl - The base URL of the API endpoint.
 * @returns {Promise<number>} A promise that resolves with the transaction index, or -1 if not found.
 * @throws {Error} If fetching transaction index fails after all retries.
 */
export async function getTxIndexInBlock(txid: string, baseUrl: string): Promise<number> {
  try {
    const resp = await apiGet(`${baseUrl}/tx/${txid}/merkle-proof`);
    return resp.body.pos;
  } catch (error) {
    // Sensitive: txid should only go through structured logs.
    logger.error("Error getting tx index", {
      txid,
      error: error instanceof Error ? { message: error.message, stack: error.stack } : String(error),
    });
    return -1;
  }
}

/**
 * Creates a promise that resolves after a specified number of milliseconds.
 * This function can be used to introduce a delay in async functions.
 * @param {number} ms - The number of milliseconds to delay.
 * @returns {Promise<void>} A promise that resolves after the specified delay.
 */
async function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Generic retry mechanism for async functions
 * @template T The type of the value that the operation returns
 * @param {() => Promise<T>} operation - Function to retry
 * @param {number} [maxRetries=MAX_RETRIES] - Maximum number of retries
 * @param {number} [retryDelay=RETRY_DELAY] - Initial delay between retries in milliseconds
 * @returns {Promise<T>} The result of the operation
 * @throws {Error} If all retry attempts fail
 */
async function retryOperation<T>(
  operation: () => Promise<T>,
  maxRetries: number = MAX_RETRIES,
  retryDelay: number = RETRY_DELAY,
): Promise<T> {
  let retries = 0;
  while (true) {
    try {
      return await operation();
    } catch (error: any) {
      retries++;
      logger.warn("Attempt failed", {
        attempt: retries,
        error: error instanceof Error ? error.message : String(error),
      });

      if (retries >= maxRetries) {
        logger.error("All attempts failed", {
          attempts: maxRetries,
          error: error instanceof Error ? { message: error.message, stack: error.stack } : String(error),
        });
        throw error;
      }

      await delay(retryDelay * retries);
    }
  }
}

/**
 * Retrieves the status of a transaction by its ID.
 * @async
 * @param {string} txid - The unique identifier of the transaction.
 * @param {string} baseUrl - The base URL of the API.
 * @returns {Promise<any>} A promise that resolves with the transaction status.
 * @throws {Error} If all retry attempts fail.
 */
export async function getTransactionStatus(txid: string, baseUrl: string): Promise<any> {
  let retries = 0;

  while (retries < MAX_RETRIES) {
    try {
      const resp = await apiGet(`${baseUrl}/tx/${txid}/status`).timeout({
        response: 5000, // Wait 5 seconds for the server to start sending
        deadline: 60000, // Allow 1 minute for the file to finish loading
      });
      return resp.body;
    } catch (error: any) {
      retries++;
      // Sensitive: txid should only go through structured logs.
      logger.warn("Attempt failed for txid status", {
        attempt: retries,
        txid,
        error: error instanceof Error ? error.message : String(error),
      });

      if (retries >= MAX_RETRIES) {
        logger.error("All attempts failed for txid status", {
          txid,
          error: error instanceof Error ? { message: error.message, stack: error.stack } : String(error),
        });
        throw error; // Throw the error after all retries have failed
      }

      // Wait before retrying
      await delay(RETRY_DELAY * retries);
    }
  }
}

/**
 * Fetches the proof for a specific transaction.
 *
 * @param {string} txid - The transaction ID to fetch proof for.
 * @param {string} baseUrl - The base URL of the API endpoint.
 * @returns {Promise<any>} A promise that resolves with the transaction proof.
 * @throws {Error} If fetching transaction proof fails.
 */
export async function getTxProof(txid: string, baseUrl: string): Promise<any> {
  try {
    const resp = await apiGet(`${baseUrl}/tx/${txid}/proof`);
    return resp.body;
  } catch (error) {
    // Sensitive: txid should only go through structured logs.
    logger.error("Error fetching transaction proof", {
      txid,
      error: error instanceof Error ? { message: error.message, stack: error.stack } : String(error),
    });
    throw new Error("Failed to fetch transaction proof");
  }
}

/**
 * Fetches the header of a specific block.
 *
 * @param {string} blockHash - The block hash to fetch the header for.
 * @param {string} baseUrl - The base URL of the API endpoint.
 * @returns {Promise<any>} A promise that resolves with the block header.
 * @throws {Error} If fetching block header fails.
 */
export async function getBlockHeader(blockHash: string, baseUrl: string): Promise<any> {
  try {
    const resp = await apiGet(`${baseUrl}/block/${blockHash}/header`);
    return resp.body;
  } catch (error) {
    // Sensitive: block hash should only go through structured logs.
    logger.error("Error fetching block header", {
      blockHash,
      error: error instanceof Error ? { message: error.message, stack: error.stack } : String(error),
    });
    throw new Error("Failed to fetch block header");
  }
}

/**
 * Submits a transaction to the cross-chain bridge.
 *
 * @param {any} tx - The transaction to submit.
 * @param {any} proof - The proof for the transaction.
 * @param {string} opReturn - The OP_RETURN data.
 * @param {string} imuaAddress - The IMUA address.
 * @returns {Promise<void>} A promise that resolves when the submission is complete.
 * @throws {Error} If submitting to the cross-chain bridge fails.
 */
export async function submitToCrossChainBridge(
  tx: any,
  proof: any,
  opReturn: string,
  imuaAddress: string,
): Promise<void> {
  try {
    const resp = await apiPost("https://crosschainbridge.example.com/submit").send({
      tx,
      proof,
      opReturn,
      imuaAddress,
    });
    // Sensitive: response payload may contain transaction details.
    logger.info("Submitted to cross-chain bridge", { status: resp.status });
  } catch (error) {
    logger.error("Error submitting to cross-chain bridge", {
      error: error instanceof Error ? { message: error.message, stack: error.stack } : String(error),
    });
    throw new Error("Failed to submit to cross-chain bridge");
  }
}

/**
 * Fetches latest confirmed transactions until finding target transaction's block
 * @param {string} address - The vault address
 * @param {string} baseUrl - The base URL of the API
 * @param {string} targetTxId - Get txs newer than this tx
 * @returns {Promise<any[]>} Transactions newer than targetTxId
 */
export async function getNewerConfirmedTxs(
  address: string,
  baseUrl: string,
  targetTxId?: string,
): Promise<ConfirmedBTCTransaction[]> {
  let allTxs: any[] = [];
  let lastSeenTxId: string | undefined;
  let reachedTargetBlock = false;

  if (!targetTxId) {
    // Get full tx history
    while (true) {
      const url = lastSeenTxId
        ? `${baseUrl}/address/${address}/txs/chain/${lastSeenTxId}`
        : `${baseUrl}/address/${address}/txs`;

      const txs = await retryOperation(async () => {
        const resp = await apiGet(url).timeout({ response: 5000, deadline: 60000 });
        return resp.body as BTCTransaction[];
      });

      if (txs.length === 0) break;

      // First filter confirmed txs, then get their indices
      const confirmedTxs = txs.filter((tx) => tx.status.confirmed);
      for (const tx of confirmedTxs) {
        tx.status.txIndex = await getTxIndexInBlock(tx.txid, baseUrl);
        allTxs.push(tx);
      }

      lastSeenTxId = txs[txs.length - 1].txid;
    }
    return allTxs;
  }

  // First get target tx's block height and index
  const targetTx = await retryOperation(async () => {
    const resp = await apiGet(`${baseUrl}/tx/${targetTxId}`).timeout({ response: 5000, deadline: 60000 });
    return resp.body;
  });
  const targetBlockHeight = targetTx.status.block_height;
  const targetTxIndex = await getTxIndexInBlock(targetTxId, baseUrl);

  // Collect all relevant txs
  while (!reachedTargetBlock) {
    const url = lastSeenTxId
      ? `${baseUrl}/address/${address}/txs/chain/${lastSeenTxId}`
      : `${baseUrl}/address/${address}/txs`;

    const txs = await retryOperation(async () => {
      const resp = await apiGet(url).timeout({ response: 5000, deadline: 60000 });
      return resp.body as BTCTransaction[];
    });

    if (txs.length === 0) break;

    const confirmedTxs = txs.filter((tx) => tx.status.confirmed);
    for (const tx of confirmedTxs) {
      if (tx.status.block_height && tx.status.block_height < targetBlockHeight) {
        reachedTargetBlock = true;
        break;
      }

      if (tx.status.block_height && tx.status.block_height > targetBlockHeight) {
        // Get index for tx from newer blocks
        tx.status.txIndex = await getTxIndexInBlock(tx.txid, baseUrl);
        allTxs.push(tx);
      } else if (tx.status.block_height && tx.status.block_height === targetBlockHeight) {
        // Get index for tx in same block
        const txIndex = await getTxIndexInBlock(tx.txid, baseUrl);
        tx.status.txIndex = txIndex;
        if (txIndex > targetTxIndex) {
          allTxs.push(tx);
        }
      }
    }

    if (!reachedTargetBlock) {
      lastSeenTxId = txs[txs.length - 1].txid;
    }
  }

  return allTxs;
}
