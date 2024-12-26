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

// Initialize Bitcoin ECC library
bc.initEccLib(ecc);

/**
 * Interface for transaction building parameters
 */
interface TransactionParams {
  fromAddress: string;
  toAddress: string;
  amount: number;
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
 * Interface for transaction build result
 */
interface TransactionBuildResult {
  psbt: bc.Psbt;
  calculatedTxid: string;
}
/**
 * Interface for transaction calculation result
 */
interface TransactionCalculation {
  fee: number;
  change: number;
  selectedUtxos: Utxo[];
  totalAmount: number;
}
/**
 * Bitcoin Transaction Builder class
 * Handles the construction, signing, and broadcasting of Bitcoin transactions
 */
class BitcoinTransactionBuilder {
  private network: bc.Network;
  private psbt: bc.Psbt;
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
    this.psbt = new bc.Psbt({ network });
    this.txCache = new Map();
    this.initializePsbt();
  }

  /**
   * Initialize PSBT with default settings
   * Sets version and locktime for the transaction
   */
  private initializePsbt(): void {
    this.psbt.setVersion(2);
    this.psbt.setLocktime(0);
  }

  /**

   * Get current network fee rate
   * Fetches real-time fee rate from the network
   * @returns Promise resolving to current fee rate
   * @throws Error if fee rate cannot be retrieved or is invalid
   */
  private async getCurrentFeeRate(): Promise<number> {
    try {
      const feeRate = await getFeeRate(this.baseUrl);
      if (!feeRate || feeRate <= 0) {
        throw new Error("Invalid fee rate received");
      }
      return feeRate;
    } catch (error) {
      throw new Error(`Failed to get current fee rate: ${error}`);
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

    try {
      // Validate the transaction amount
      this.validateAmount(amount, dustThreshold);

      // Calculate transaction parameters
      const { fee, change, selectedUtxos } = await this.calculateTransactionParameters(params);

      // Add inputs to the transaction
      for (const utxo of selectedUtxos) {
        await addInputBasedOnAddressType(this.psbt, utxo, fromAddress);
      }

      // Add recipient output
      this.psbt.addOutput({
        address: toAddress,
        value: amount,
      });

      // Add change output if above dust threshold
      if (change > btcConfig.DUST_THRESHOLD) {
        this.psbt.addOutput({
          address: fromAddress,
          value: change,
        });
      }

      // Sign and broadcast the transaction
      return await this.signAndBroadcast(fromAddress);
    } catch (error) {
      console.error("Transaction building failed:", error);
      throw error;
    }
  }
  /**
   * Calculate transaction parameters without building PSBT
   * @param params Transaction parameters
   * @returns Promise resolving to transaction calculation details
   */
  private async calculateTransactionParameters(params: TransactionParams): Promise<TransactionCalculation> {
    const { fromAddress, amount } = params;
    const currentFeeRate = await this.getCurrentFeeRate();
    const { selectedUtxos, totalAmount } = await this.collectAndProcessUtxos(fromAddress, amount);
    const fee = await estimateFee(selectedUtxos.length, currentFeeRate);
    const change = totalAmount - amount - fee;
    return {
      fee,
      change,
      selectedUtxos,
      totalAmount,
    };
  }
  /**
   * Pre-calculate transaction ID without signing
   * @param params Transaction parameters
   * @returns Promise resolving to calculated transaction ID and PSBT
   */
  public async preCalculateTxid(params: TransactionParams): Promise<TransactionBuildResult> {
    const { fromAddress, toAddress, amount, dustThreshold } = params;
    try {
      // Validate amount
      this.validateAmount(amount, dustThreshold);
      // Calculate transaction parameters
      const { fee, change, selectedUtxos, totalAmount } = await this.calculateTransactionParameters(params);
      if (change < 0) {
        throw new Error(`Insufficient funds! Available: ${totalAmount}, needed: ${amount + fee}`);
      }
      // Create new Transaction for TXID calculation
      // For Native SegWit addresses, the calculated txid will match the final broadcasted txid
      // because the witness data is segregated and doesn't affect txid calculation
      const tx = new bc.Transaction();
      tx.version = 2; // Set transaction version
      // Add inputs (previous transaction outputs)
      // Note: txid needs to be reversed due to Bitcoin's internal byte order
      for (const utxo of selectedUtxos) {
        tx.addInput(Buffer.from(utxo.txid, "hex").reverse(), utxo.vout);
      }
      // Add recipient output with address script and amount
      tx.addOutput(bc.address.toOutputScript(toAddress, this.network), amount);
      // Add change output if above dust threshold
      // This prevents creating outputs with economically insignificant amounts
      if (change > btcConfig.DUST_THRESHOLD) {
        tx.addOutput(bc.address.toOutputScript(fromAddress, this.network), change);
      }
      // Calculate txid
      // For SegWit transactions, this will be identical to the final transaction ID
      // as witness data is not included in the txid calculation
      const calculatedTxid = tx.getId();
      // Create PSBT (Partially Signed Bitcoin Transaction) for the actual transaction
      // This will be used for signing the transaction later
      const calculationPsbt = new bc.Psbt({ network: this.network });
      calculationPsbt.setVersion(2);
      calculationPsbt.setLocktime(0);
      // Add inputs to PSBT with witness UTXO information
      // This is required for signing SegWit transactions
      for (const utxo of selectedUtxos) {
        calculationPsbt.addInput({
          hash: utxo.txid,
          index: utxo.vout,
          witnessUtxo: {
            script: bc.address.toOutputScript(fromAddress, this.network),
            value: utxo.value,
          },
        });
      }
      // Add outputs to PSBT
      // These must match the outputs in the transaction above
      calculationPsbt.addOutput({
        address: toAddress,
        value: amount,
      });
      // Add change output to PSBT if above dust threshold
      if (change > btcConfig.DUST_THRESHOLD) {
        calculationPsbt.addOutput({
          address: fromAddress,
          value: change,
        });
      }

      return {
        psbt: calculationPsbt,
        calculatedTxid,
      };
    } catch (error) {
      console.error("Pre-calculation failed:", error);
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
   * Collect and process UTXOs for transaction
   * @param fromAddress Source address
   * @param requiredAmount Required amount for transaction
   * @returns Promise resolving to processed UTXOs
   */
  private async collectAndProcessUtxos(fromAddress: string, requiredAmount: number): Promise<ProcessedUtxos> {
    const utxos = await getUtxos(fromAddress, this.baseUrl);
    const filteredUtxos = await this.filterUtxosEfficiently(utxos);
    return this.selectOptimalUtxos(filteredUtxos, requiredAmount);
  }

  /**
   * Efficiently filter UTXOs using parallel processing
   * @param utxos Array of UTXOs to filter
   * @returns Promise resolving to filtered UTXOs
   */
  private async filterUtxosEfficiently(utxos: Utxo[]): Promise<Utxo[]> {
    const utxoPromises = utxos.map(async (utxo) => {
      const txDetails = await this.getTransactionWithCache(utxo.txid);
      return this.validateUtxo(utxo, txDetails) ? utxo : null;
    });

    const results = await Promise.all(utxoPromises);
    return results.filter((utxo): utxo is Utxo => utxo !== null);
  }

  /**
   * Validate individual UTXO
   * @param utxo UTXO to validate
   * @param txDetails Transaction details
   * @returns boolean indicating if UTXO is valid
   */
  private validateUtxo(utxo: Utxo, txDetails: any): boolean {
    // Implement specific validation logic as needed
    return true;
  }

  /**
   * Select optimal UTXOs for transaction
   * @param utxos Available UTXOs
   * @param targetAmount Target amount to send
   * @returns Selected UTXOs and total amount
   */
  private selectOptimalUtxos(utxos: Utxo[], targetAmount: number): ProcessedUtxos {
    let totalAmount = 0;
    const selectedUtxos: Utxo[] = [];

    for (const utxo of utxos) {
      selectedUtxos.push(utxo);
      totalAmount += utxo.value;

      if (totalAmount >= targetAmount) {
        break;
      }
    }

    return { selectedUtxos, totalAmount };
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

    const txDetails = await getTransactionDetails(txid, this.baseUrl);
    this.txCache.set(txid, txDetails);
    return txDetails;
  }

  /**
   * Sign and broadcast transaction
   * @param fromAddress Source address
   * @returns Promise resolving to transaction ID
   * @throws Error if signing or broadcasting fails
   */
  private async signAndBroadcast(fromAddress: string): Promise<string> {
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
    const signedTx = await signPsbtWithEndpoint(this.psbt, signingKey);

    // Broadcast transaction
    const txid = await postTransaction(this.baseUrl, signedTx);
    console.log(`Transaction broadcast successful. TXID: ${txid}`);

    return txid;
  }
}

/**
 * Calculate Bitcoin transaction ID without signing or broadcasting
 * @param tx Transaction details
 * @returns Promise resolving to calculated transaction ID
 */
export async function calculateBtcTransactionId(tx: CrossChainTx): Promise<string> {
  const builder = new BitcoinTransactionBuilder(getNetworkFromAddress(tx.fromAddress), btcConfig.BITCOIN_RPC);
  const { calculatedTxid } = await builder.preCalculateTxid({
    fromAddress: tx.fromAddress || transferConfig.FROM_ADDRESS,
    toAddress: tx.toAddress || transferConfig.TO_ADDRESS,
    amount: Math.floor(parseFloat(tx.amount) * 100000000),
    dustThreshold: btcConfig.DUST_THRESHOLD,
  });
  return calculatedTxid;
}
/**
 * Execute a Bitcoin principal withdrawal transaction
 * @param tx Transaction details
 * @returns Promise resolving to transaction ID
 */
export async function execBtcPrincipalTransaction(tx: CrossChainTx): Promise<string> {
  const builder = new BitcoinTransactionBuilder(getNetworkFromAddress(tx.fromAddress), btcConfig.BITCOIN_RPC);

  return await builder.buildTransaction({
    fromAddress: tx.fromAddress || transferConfig.FROM_ADDRESS,
    toAddress: tx.toAddress || transferConfig.TO_ADDRESS,
    amount: Math.floor(parseFloat(tx.amount) * 100000000),
    dustThreshold: btcConfig.DUST_THRESHOLD,
  });
}

/**
 * Execute a Bitcoin reward withdrawal transaction
 * @param tx Transaction details
 * @returns Promise resolving to transaction ID
 */
export async function execBtcRewardTransaction(tx: CrossChainTx): Promise<string> {
  const builder = new BitcoinTransactionBuilder(
    getNetworkFromAddress(btcConfig.REWARD_VAULT_ADDRESS),
    btcConfig.BITCOIN_RPC,
  );

  return await builder.buildTransaction({
    fromAddress: btcConfig.REWARD_VAULT_ADDRESS,
    toAddress: tx.toAddress || transferConfig.TO_ADDRESS,
    amount: Math.floor(parseFloat(tx.amount) * 100000000),
    dustThreshold: btcConfig.DUST_THRESHOLD,
  });
}
export { BitcoinTransactionBuilder, type TransactionParams };
