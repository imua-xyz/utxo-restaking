import { Client } from 'xrpl';
import * as lodash from 'lodash';
import { createLogger } from '../utils/logger';

/**
 * Configuration interface for XRP scanner
 */
interface XrpConfig {
  NODES: string[];
  MIN_CONFIRMATIONS: number;
  TIMEOUT: number;
  DEFAULT_LIMIT: number;
}

/**
 * Default XRP network configuration
 */
const DEFAULT_CONFIG: XrpConfig = {
  NODES: [
    'wss://xrplcluster.com',
    'wss://s1.ripple.com',
    'wss://s2.ripple.com',
    'wss://s-west.ripple.com',
    'wss://s-east.ripple.com'
  ],
  MIN_CONFIRMATIONS: 1,
  TIMEOUT: 2000,
  DEFAULT_LIMIT: 30
};

/**
 * Interface for transaction scanning results
 */
interface ScanTransaction {
  txid: string;
  height: number;
  direction: 'RECEIVE' | 'SEND';
  time: number;
  amount: number;
  fee: number;
  to: string[];
  status: number;
}

/**
 * XRP Transaction Scanner class for interacting with XRP ledger
 * Provides functionality to scan transactions and manage connections to XRP nodes
 */
class MonitorXrpSrv {
  private clientArray: Client[];
  private isActive: boolean = true;
  private timer: NodeJS.Timeout | null = null;
  private logger: ReturnType<typeof createLogger>;

  /**
   * Creates an instance of XrpScanner
   * @param {XrpConfig} config - Configuration for the scanner
   * @param {number} timeoutSecond - Operation timeout in seconds
   * @param {number} errInterval - Error retry interval in milliseconds
   * @param {number} okInterval - Success interval in milliseconds
   */
  constructor(
    private readonly config: XrpConfig = DEFAULT_CONFIG,
    private readonly timeoutSecond: number = 300,
    private errInterval: number = 60000,
    private okInterval: number = 30000
  ) {
    this.logger = createLogger({
      serviceName: 'xrpsrv',
      logDir: 'logs/xrpsrv',
      level: 'info'
    });

    try {
      this.validateConfig();
      this.clientArray = this.config.NODES.map(node =>
        new Client(node, { timeout: this.config.TIMEOUT })
      );
      this.setupSignalHandlers();
    } catch (error) {
      this.logger.error('Failed to initialize XRP scanner:', error);
      throw error;
    }
  }

  /**
   * Validates the XRP configuration
   * @private
   * @throws {Error} If any required configuration is missing or invalid
   */
  private validateConfig(): void {
    if (!this.config.NODES || this.config.NODES.length === 0) {
      throw new Error('No XRP nodes configured');
    }

    if (this.config.MIN_CONFIRMATIONS < 1) {
      throw new Error('Minimum confirmations must be at least 1');
    }

    // Validate node URLs
    this.config.NODES.forEach(node => {
      try {
        new URL(node);
      } catch (error) {
        throw new Error(`Invalid node URL: ${node}`);
      }
    });

    this.logger.info('XRP configuration validated successfully', {
      nodes: this.config.NODES,
      minConfirmations: this.config.MIN_CONFIRMATIONS
    });
  }

  /**
   * Sets up signal handlers for graceful shutdown
   * @private
   */
  private setupSignalHandlers(): void {
    const signals = ['SIGINT', 'SIGTERM', 'SIGQUIT'];
    signals.forEach(signal => {
      process.on(signal, () => {
        this.logger.info(`Received ${signal}. Gracefully shutting down.`);
        this.stop();
      });
    });

    process.on('uncaughtException', (error) => {
      this.logger.error('Uncaught Exception:', error);
      this.stop();
    });

    process.on('unhandledRejection', (reason, promise) => {
      this.logger.error('Unhandled Rejection at:', promise, 'reason:', reason);
      this.stop();
    });
  }

  /**
   * Gets an available client connection from the pool
   * @private
   * @param {number} [index] - Optional specific client index
   * @returns {Promise<Client>} Connected XRP client
   */
  private async getClient(index?: number): Promise<Client> {
    const client = index === undefined
      ? lodash.sample(this.clientArray)
      : this.clientArray[index];

    if (!client) {
      throw new Error('No available XRP client');
    }

    if (!client.isConnected()) {
      await client.connect();
    }

    return client;
  }

  /**
   * Scans transactions for a given XRP address
   * @param {string} address - XRP address to scan
   * @param {number} [page=1] - Page number for pagination
   * @returns {Promise<ScanTransaction[]>} Array of transactions
   */
  async getScanTransaction(address: string, page: number = 1): Promise<ScanTransaction[]> {
    try {
      const client = await this.getClient();
      const result = await client.request({
        command: 'account_tx',
        account: address,
        limit: this.config.DEFAULT_LIMIT
      });

      return this.processTransactions(result.result.transactions);
    } catch (error) {
      this.logger.error(`Error scanning transactions for ${address}:`, error);
      throw error;
    }
  }

  /**
   * Processes raw transactions into standardized format
   * @private
   * @param {any[]} transactions - Raw transaction data
   * @returns {ScanTransaction[]} Processed transactions
   */
  private processTransactions(transactions: any[]): ScanTransaction[] {
    return transactions
      .filter(tx => tx.tx.TransactionType === 'Payment')
      .map(tx => ({
        txid: tx.tx.hash,
        height: tx.tx.ledger_index,
        direction: 'SEND', // Determine direction based on your logic
        time: tx.tx.date + 946656000,
        amount: Number(tx.tx.Amount),
        fee: Number(tx.tx.Fee),
        to: [tx.tx.Destination],
        status: tx.validated ? 1 : 0
      }));
  }

  /**
   * Stops the XRP scanner
   * @public
   */
  public stop(): void {
    this.isActive = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    // Disconnect all clients
    Promise.all(
      this.clientArray.map(client =>
        client.isConnected() ? client.disconnect() : Promise.resolve()
      )
    ).then(() => {
      this.logger.info('XRP Scanner stopped');
      setTimeout(() => process.exit(0), 1000);
    });
  }
}

async function main() {
  try {
    const scanner = new MonitorXrpSrv();
    const address = 'rXXXXXXXXXXXXXXXXXXXXXXXXXXXXX';
    const transactions = await scanner.getScanTransaction(address);
    console.log('Transactions:', transactions);
  } catch (error) {
    console.error('Failed to start XRP scanner:', error);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}
