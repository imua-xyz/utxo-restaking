import assert from "assert";
import * as bc from "bitcoinjs-lib";
import { Base58CheckResult, Bech32Result, fromBase58Check, fromBech32 } from "bitcoinjs-lib/src/address";
import type * as cs from "@cubist-labs/cubesigner-sdk";
import type { TransactionOutput } from "bitcoinjs-lib/src/psbt";
import * as bitcoin from "bitcoinjs-lib";
import { MfaManager } from "../cubist/mfaManager";
import { cubeSignerConfig } from "../config/config";
import logger from "./proxyLogger";

type AddressType = "legacy" | "segwit_nested" | "segwit_native" | "segwit_taproot";

export const SATS_PER_BTC = 100000000;

export interface Utxo {
  // The unique identifier of the transaction containing this UTXO
  // It's a 64-character hexadecimal string representing the transaction hash
  // Example: "1a2b3c4d5e6f7g8h9i0j1k2l3m4n5o6p7q8r9s0t1u2v3w4x5y6z7a8b9c0d"
  txid: string;

  // The output index of this UTXO in its source transaction
  // It's a zero-based integer indicating which output of the transaction this UTXO represents
  // Example: 0 means it's the first output in the transaction
  vout: number;

  // The amount of bitcoin in this UTXO, denominated in satoshis
  // 1 bitcoin = 100,000,000 satoshis
  // Example: 5000000 represents 0.05 BTC
  value: number;

  // The complete transaction data containing this UTXO, as a hexadecimal string
  // It includes all details of the transaction, such as inputs and outputs
  // This field is primarily used for non-SegWit transactions
  tx: string;

  // Optional field used for Taproot (P2TR) outputs
  // If present, it represents the internal public key of the Taproot output as a hexadecimal string
  // This field is only used when dealing with Taproot addresses
  tapInternalKey?: string;
}

/**
 * Configuration interface for multisig addresses
 * @interface MultisigConfig
 */
interface MultisigConfig {
  /** Number of required signatures */
  m: number;
  /** Total number of public keys */
  n: number;
  /** List of public keys in hexadecimal format */
  pubkeys: string[];
  /** Bitcoin network (testnet or mainnet) */
  network: bitcoin.Network;
}

export interface MempoolTx {
  // The unique identifier of the transaction
  // It's a 64-character hexadecimal string representing the transaction hash
  // Example: "1a2b3c4d5e6f7g8h9i0j1k2l3m4n5o6p7q8r9s0t1u2v3w4x5y6z7a8b9c0d"
  txid: string;

  // An object containing information about the transaction's status
  status: {
    // Indicates whether the transaction has been confirmed in a block
    // true if the transaction is confirmed, false if it's still in the mempool
    confirmed: boolean;

    // Optional: The height of the block in which the transaction was confirmed
    // Only present if the transaction is confirmed (confirmed: true)
    // Example: 680000
    block_height?: number;

    // Optional: The hash of the block in which the transaction was confirmed
    // Only present if the transaction is confirmed (confirmed: true)
    // It's a 64-character hexadecimal string representing the block hash
    // Example: "00000000000000000007878ec04bb2b2e12317804810f4c26033585b3f81ffaa"
    block_hash?: string;
  };
}

/**
 * Determines the type of a Bitcoin address.
 *
 * @param {string} address - The Bitcoin address to check.
 * @param {bc.networks.Network} network - The Bitcoin network (mainnet or testnet).
 * @returns {AddressType} - The type of the address.
 */
export function getAddressType(address: string, network: bc.networks.Network): AddressType {
  try {
    const decodeBase58: Base58CheckResult = fromBase58Check(address);
    if (decodeBase58.version === network.pubKeyHash) {
      return "legacy";
    }
    if (decodeBase58.version === network.scriptHash) {
      return "segwit_nested";
    }
  } catch (e) {
    // Ignore Base58 decoding errors and try Bech32 decoding
  }

  try {
    const decodeBech32: Bech32Result = fromBech32(address);
    if (decodeBech32.prefix !== network.bech32) {
      throw new Error(`${address} has an invalid prefix`);
    }
    if (decodeBech32.version === 0) {
      return "segwit_native";
    } else if (decodeBech32.version === 1) {
      return "segwit_taproot";
    }
  } catch (e) {
    // Ignore Bech32 decoding errors and return default type
  }

  return "legacy";
}

/**
 * Estimates the virtual bytes of a transaction given the number of inputs.
 *
 * @param {number} nInputs - The number of inputs in the transaction.
 * @returns {number} - The estimated virtual byte size of the transaction.
 */
export function estimateTxVbytes(nInputs: number): number {
  const nOutputs = 2;
  const inputRate = 68;
  const outputRate = 31;
  const overhead = 10.5;
  return Math.ceil(overhead + nInputs * inputRate + nOutputs * outputRate);
}

/**
 * Estimates the fee for a transaction.
 *
 * @param {number} nInputs - The number of inputs in the transaction.
 * @param {number} feeRate - The fee rate in satoshis per virtual byte.
 * @returns {Promise<number>} - The estimated fee in satoshis.
 */
export async function estimateFee(nInputs: number, feeRate: number): Promise<number> {
  const txVbytes = estimateTxVbytes(nInputs);
  return Math.ceil(txVbytes * feeRate);
}

/**
 * Converts satoshis to Bitcoin.
 *
 * @param {bigint} satoshis - The amount in satoshis.
 * @returns {number} - The equivalent amount in Bitcoin.
 */
export function convertSatToBtc(satoshis: bigint): number {
  return Number(satoshis) / SATS_PER_BTC;
}

/**
 * Converts a hexadecimal string to a Buffer.
 *
 * @param {string} hex - The hexadecimal string.
 * @returns {Buffer} - The resulting Buffer.
 */
export function hexToBytes(hex: string): Buffer {
  if (hex.length >= 2 && hex.slice(0, 2) == "0x") {
    hex = hex.substring(2);
  }
  return Buffer.from(hex, "hex");
}

/**
 * Determines the Bitcoin network from an address.
 *
 * @param {string} addr - The Bitcoin address.
 * @returns {bc.networks.Network} - The network (mainnet or testnet).
 * @throws Will throw an error if the address is invalid.
 */
export function getNetworkFromAddress(addr: string): bc.networks.Network {
  if (addr.startsWith("bc1")) {
    return bc.networks.bitcoin;
  } else if (addr.startsWith("tb1")) {
    return bc.networks.testnet;
  } else if (addr.startsWith("1") || addr.startsWith("3")) {
    return bc.networks.bitcoin;
  } else if (addr.startsWith("m") || addr.startsWith("n") || addr.startsWith("2")) {
    return bc.networks.testnet;
  } else {
    throw new Error(`Invalid Bitcoin address: '${addr}'`);
  }
}

/**
 * Determines the address type based on the address string and network
 * @param {string} address - The Bitcoin address
 * @returns {string} The address type
 */
export function determineAddressType(address: string): string {
  // First, verify that the address matches the provided network
  const detectedNetwork = getNetworkFromAddress(address);
  if (detectedNetwork === bc.networks.bitcoin) {
    if (address.startsWith("1")) return "p2pkh";
    if (address.startsWith("3")) return "p2sh";
    if (address.startsWith("bc1q")) return "p2wpkh";
    if (address.startsWith("bc1p")) return "p2tr";
    if (address.startsWith("bc1") && address.length === 62) return "p2wsh";
  } else if (detectedNetwork === bc.networks.testnet) {
    if (address.startsWith("m") || address.startsWith("n")) return "p2pkh";
    if (address.startsWith("2")) return "p2sh";
    if (address.startsWith("tb1q")) return "p2wpkh";
    if (address.startsWith("tb1p")) return "p2tr";
    if (address.startsWith("tb1") && address.length === 62) return "p2wsh";
  }

  throw new Error("Unknown address type");
}

/**
 * Adds a P2PKH (Pay-to-Public-Key-Hash, Legacy) input to the PSBT.
 * @param {bitcoin.Psbt} psbt - The Partially Signed Bitcoin Transaction object.
 * @param {Utxo} utxo - The Unspent Transaction Output to add as input.
 * @param {string} fromAddress - The source address of the UTXO.
 * @throws {Error} If the full transaction data is not provided.
 */
function addLegacyInput(psbt: bitcoin.Psbt, utxo: Utxo, fromAddress: string) {
  if (!utxo.tx) {
    throw new Error("Full transaction data is required for legacy inputs");
  }
  psbt.addInput({
    hash: utxo.txid,
    index: utxo.vout,
    nonWitnessUtxo: Buffer.from(utxo.tx, "hex"),
  });
}

/**
 * Adds a P2SH (Pay-to-Script-Hash) input to the PSBT.
 * @param {bitcoin.Psbt} psbt - The Partially Signed Bitcoin Transaction object.
 * @param {Utxo} utxo - The Unspent Transaction Output to add as input.
 * @param {string} fromAddress - The source address of the UTXO.
 * @throws {Error} If the full transaction data is not provided.
 */
async function addP2SHInput(psbt: bitcoin.Psbt, utxo: Utxo, fromAddress: string) {
  if (!utxo.tx) {
    throw new Error("Full transaction data is required for P2SH inputs");
  }
  const redeemScript = await getRedeemScript(fromAddress);
  psbt.addInput({
    hash: utxo.txid,
    index: utxo.vout,
    redeemScript: redeemScript,
    nonWitnessUtxo: Buffer.from(utxo.tx, "hex"),
  });
}

/**
 * Adds a P2WPKH (Pay-to-Witness-Public-Key-Hash, Native SegWit) input to the PSBT.
 * @param {bitcoin.Psbt} psbt - The Partially Signed Bitcoin Transaction object.
 * @param {Utxo} utxo - The Unspent Transaction Output to add as input.
 * @param {string} fromAddress - The source address of the UTXO.
 */
function addNativeSegwitInput(psbt: bitcoin.Psbt, utxo: Utxo, fromAddress: string) {
  const network = getNetworkFromAddress(fromAddress);
  const script = bitcoin.address.toOutputScript(fromAddress, network);
  psbt.addInput({
    hash: utxo.txid,
    index: utxo.vout,
    witnessUtxo: {
      script: script,
      value: utxo.value,
    },
  });
}

/**
 * Adds a P2WSH (Pay-to-Witness-Script-Hash) input to the PSBT.
 * @param {bitcoin.Psbt} psbt - The Partially Signed Bitcoin Transaction object.
 * @param {Utxo} utxo - The Unspent Transaction Output to add as input.
 * @param {string} fromAddress - The source address of the UTXO.
 */
function addP2WSHInput(psbt: bitcoin.Psbt, utxo: Utxo, fromAddress: string) {
  const network = getNetworkFromAddress(fromAddress);
  const script = bitcoin.address.toOutputScript(fromAddress, network);
  const witnessScript = getWitnessScript(fromAddress);
  psbt.addInput({
    hash: utxo.txid,
    index: utxo.vout,
    witnessUtxo: {
      script: script,
      value: utxo.value,
    },
    witnessScript: witnessScript,
  });
}

/**
 * Adds a P2TR (Pay-to-Taproot) input to the PSBT.
 * @param {bitcoin.Psbt} psbt - The Partially Signed Bitcoin Transaction object.
 * @param {Utxo} utxo - The Unspent Transaction Output to add as input.
 * @param {string} fromAddress - The source address of the UTXO.
 */
function addTaprootInput(psbt: bitcoin.Psbt, utxo: Utxo, fromAddress: string) {
  const network = getNetworkFromAddress(fromAddress);
  const script = bitcoin.address.toOutputScript(fromAddress, network);
  psbt.addInput({
    hash: utxo.txid,
    index: utxo.vout,
    witnessUtxo: {
      script: script,
      value: utxo.value,
    },
  });
}

/**
 * Adds an input to the PSBT based on the address type.
 * @param {bitcoin.Psbt} psbt - The Partially Signed Bitcoin Transaction object.
 * @param {Utxo} utxo - The Unspent Transaction Output to add as input.
 * @param {string} fromAddress - The source address of the UTXO.
 * @throws {Error} If the address type is unsupported or if required scripts are missing.
 */
export async function addInputBasedOnAddressType(psbt: bitcoin.Psbt, utxo: Utxo, fromAddress: string): Promise<void> {
  const addressType = determineAddressType(fromAddress);
  switch (addressType) {
    case "p2pkh":
      addLegacyInput(psbt, utxo, fromAddress);
      break;
    case "p2sh":
      await addP2SHInput(psbt, utxo, fromAddress);
      break;
    case "p2wpkh":
      addNativeSegwitInput(psbt, utxo, fromAddress);
      break;
    case "p2wsh":
      addP2WSHInput(psbt, utxo, fromAddress);
      break;
    case "p2tr":
      addTaprootInput(psbt, utxo, fromAddress);
      break;
    default:
      throw new Error(`Unsupported address type: ${addressType}`);
  }
}

/**
 * Signs a Partially Signed Bitcoin Transaction (PSBT) using a specified key.
 * Supports MFA (Multi-Factor Authentication) when enabled in configuration.
 *
 * @param {bc.Psbt} psbt - The PSBT to be signed.
 * @param {any} fromKey - The key used to sign the PSBT.
 * @returns {Promise<string>} - The hex-encoded signed transaction.
 */
export async function signPsbtWithEndpoint(psbt: bc.Psbt, fromKey: any): Promise<string> {
  // Construct the PSBT signing request
  const psbtSignRequest: cs.PsbtSignRequest = {
    psbt: psbt.toHex(),
    sign_all_scripts: false, // Usually not required, especially for key spends
  };

  try {
    // Sign the PSBT using the provided key
    const psbtSignResponse = await fromKey.signPsbt(psbtSignRequest);

    // Handle MFA if enabled and required
    const finalResponse = await handleMfaIfRequired(psbtSignResponse, fromKey);

    // Extract the signed PSBT from the response
    const signedPsbt = bc.Psbt.fromHex((finalResponse as any).psbt);

    // Finalize all inputs in the signed PSBT
    console.log("Calling finalizeAllInputs on PSBT signed with the PSBT endpoint");
    signedPsbt.finalizeAllInputs();

    // Extract the transaction and return its hex representation
    const txFromPsbt = signedPsbt.extractTransaction().toHex();
    console.log(`Result of PSBT signing endpoint: ${txFromPsbt}`);

    return txFromPsbt;
  } catch (error) {
    logger.error("Error in signPsbtWithEndpoint:", error);
    throw error;
  }
}

/**
 * Handle MFA requirements based on CubeSigner response
 * @param response The response from CubeSigner signing operation
 * @param fromKey The signing key for getting the client
 * @returns Promise resolving to the final response after MFA approval (if required)
 */
async function handleMfaIfRequired<T>(response: cs.CubeSignerResponse<T>, fromKey: any): Promise<T> {
  // Check if the response requires MFA approval based on CubeSigner's return result
  if (response.mfaId()) {
    const mfaId = response.mfaId()!;
    logger.info(`PSBT signing requires MFA approval. MFA ID: ${mfaId}`);

    try {
      // Get the client from the key (assuming the key has access to the client)
      const client = fromKey.client || (await getClientFromKey(fromKey));
      const mfaManager = new MfaManager(client);

      // Handle the MFA approval workflow
      return await mfaManager.handleMfaResponse(response);
    } catch (error) {
      logger.error(`MFA handling failed for request ${mfaId}:`, error);
      throw new Error(`MFA approval failed: ${error instanceof Error ? error.message : "Unknown error"}`);
    }
  }

  // No MFA required, return the result directly
  logger.debug("No MFA required for this signing operation");
  return await response.data();
}

/**
 * Get CubeSigner client from signing key
 * This is a fallback method to get the client when it's not directly available
 * @param fromKey The signing key
 * @returns CubeSigner client
 */
async function getClientFromKey(fromKey: any): Promise<cs.CubeSignerClient> {
  // Try to get client from the key object
  if (fromKey.client) {
    return fromKey.client;
  }

  // If key doesn't have direct client access, we need to create a new client
  // This should match the client creation logic used elsewhere in the application
  const { createCubeSignerClientWithDefault } = await import("../cubist/csClient");
  const client = await createCubeSignerClientWithDefault(cubeSignerConfig.CUBE_SIGNER_TOKEN);

  if (!client) {
    throw new Error("Failed to create CubeSigner client for MFA handling");
  }

  return client;
}

/**
 * Retrieves the multisig configuration for a given Bitcoin address.
 *
 * @param {string} address - The Bitcoin address to get the multisig configuration for.
 * @returns {MultisigConfig} The multisig configuration object.
 * @throws {Error} If no configuration is found for the given address.
 *
 * @typedef {Object} MultisigConfig
 * @property {number} m - The number of required signatures.
 * @property {number} n - The total number of public keys.
 * @property {string[]} pubkeys - An array of public keys in hexadecimal format.
 * @property {Object} network - The Bitcoin network object (testnet or mainnet).
 *
 * @example
 * const address = "2N8hwP1WmJrFF5QWABn38y63uYLhnJYJYTF";
 * const config = getMultisigConfig(address);
 * console.log(config);
 * // Output: { m: 2, n: 3, pubkeys: [...], network: {...} }
 */
function getMultisigConfig(address: string): MultisigConfig {
  console.log(`address: ${address}`);
  // Example public key array
  const pubkeys = [
    "04ab20faac779ab541f6d3ea25669a33a70ed975c843c72b7d303aa2d27f515c2fabca6f243b7b99e3d1a9a2350e1a654c359b4bdca9abe5fd54143acd4b89beb0",
    "04d028cecbbc76f6ce64778f0b9f81c1c5bb72e7524466980e48b1873e84616506520574721b9880deeef3bd566f283ee0e808bd7ef2e03a42550cab666f1eb162",
    "0446b97153afc3d770ca39d946346a5c86be765b303bf54db81f7bcd60cccaaa7f07d778eb6d183f2f527712039d0d96df4253570b5523f3e5e9434a4386ebd163",
  ];

  return {
    m: 2, // Number of required signatures
    n: pubkeys.length, // Total number of public keys
    pubkeys: pubkeys,
    network: bitcoin.networks.testnet, // Use bitcoin.networks.bitcoin for mainnet
  };
}

/**
 * Generates the redeem script for a multisig address
 * @param {string} address - The multisig address
 * @returns {Buffer} The redeem script as a Buffer
 */
export function getMultisigRedeemScript(address: string): Buffer {
  const config = getMultisigConfig(address);

  // Convert hex public keys to Buffer objects
  const pubkeyBuffers = config.pubkeys.map((hex) => Buffer.from(hex, "hex"));

  // Create the multisig redeem script
  return bitcoin.payments.p2ms({
    m: config.m,
    pubkeys: pubkeyBuffers,
    network: config.network,
  }).output!;
}

/**
 * Generates the witness script for a P2WSH multisig address
 * @param {string} address - The multisig address
 * @returns {Buffer} The witness script as a Buffer
 */
export function getWitnessScript(address: string): Buffer {
  // For P2WSH, the witness script is the same as the redeem script
  return getMultisigRedeemScript(address);
}

/**
 * Retrieves the redeem script for a given address.
 *
 * @param {string} fromAddress - The Bitcoin address to get the redeem script for.
 * @returns {Promise<Buffer  >} A promise that resolves to the redeem script as a Buffer, or null if not found.
 */
async function getRedeemScript(fromAddress: string): Promise<Buffer> {
  // Check if it's a known multisig address
  const isMultiSig = true;

  if (isMultiSig) {
    return getMultisigRedeemScript(fromAddress);
  } else {
    try {
      const redeemScript = await getRedeemScriptFromAPI(fromAddress);
      if (redeemScript) {
        return Buffer.from(redeemScript, "hex");
      }
    } catch (error) {
      console.error("Error fetching redeemScript from API:", error);
    }
  }
  // If all methods fail, throw an error
  throw new Error(`Unable to retrieve redeem script for address: ${fromAddress}`);
}

/**
 * Retrieves the P2SH redeem script from an API for a given address.
 *
 * @param {string} fromAddress - The Bitcoin address to get the P2SH redeem script for.
 * @returns {Promise<string | null>} A promise that resolves to the redeem script as a hex string, or null if not found.
 */
async function getRedeemScriptFromAPI(fromAddress: string): Promise<string> {
  // Implement API call logic
  // Return redeemScript as a hex string
  return "";
}

/**
 * Generates a P2WSH address from the multisig redeem script
 * @param {string} address - The original multisig address (used to get config)
 * @returns {string} The P2WSH address
 */
export function getP2WSHAddress(address: string): string {
  const config = getMultisigConfig(address);
  const redeemScript = getMultisigRedeemScript(address);

  const p2wsh = bitcoin.payments.p2wsh({
    redeem: { output: redeemScript, network: config.network },
    network: config.network,
  });

  return p2wsh.address!;
}

/**
 * A class representing a Bitcoin signer for asynchronous signing operations.
 */
export class BtcSigner implements bc.SignerAsync {
  public readonly publicKey: Buffer;
  public readonly network: bc.networks.Network;
  readonly #fromKey: cs.Key;
  readonly #psbt: bc.Psbt;
  readonly #inputIndex: number;
  readonly #utxos: Utxo[];

  /**
   * Constructs a BtcSigner instance.
   *
   * @param {cs.Key} fromKey - The key used for signing.
   * @param {bc.Psbt} psbt - The PSBT to be signed.
   * @param {number} inputIndex - The index of the input to sign.
   * @param {Utxo[]} utxos - The list of UTXOs.
   * @param {bc.networks.Network} network - The Bitcoin network.
   */
  constructor(fromKey: cs.Key, psbt: bc.Psbt, inputIndex: number, utxos: Utxo[], network: bc.networks.Network) {
    this.#fromKey = fromKey;
    this.#psbt = psbt;
    this.#inputIndex = inputIndex;
    this.#utxos = utxos;
    this.network = network;

    const pk = hexToBytes(fromKey.publicKey);
    assert(pk.length == 65);
    assert(pk[0] == 4);

    const parity = pk[64] & 1;
    this.publicKey = pk.subarray(0, 33);
    this.publicKey[0] = 2 | parity;
  }

  get address() {
    return this.#fromKey.materialId;
  }

  /**
   * Signs the transaction input.
   *
   * @returns {Promise<Buffer>} - The signature as a Buffer.
   */
  public async sign(): Promise<Buffer> {
    const txInput = this.#psbt.txInputs[this.#inputIndex];
    const tx: any = <any>{
      version: this.#psbt.version,
      lock_time: this.#psbt.locktime,
      input: this.#utxos.map((utxo) => {
        return {
          script_sig: "",
          witness: [],
          previous_output: `${utxo.txid}:${utxo.vout}`,
          sequence: txInput.sequence,
        };
      }),
      output: this.#psbt.txOutputs.map((txO: TransactionOutput) => {
        return {
          value: txO.value,
          script_pubkey: txO.script.toString("hex"),
        };
      }),
    };

    let paymentScript: Buffer;

    // Determine the address type and generate the corresponding payment script
    const addressType = getAddressType(this.address, this.network);
    if (addressType == "segwit_native") {
      // P2WSH address
      const witnessScript = this.#psbt.data.inputs[this.#inputIndex].witnessScript!;
      paymentScript = bc.payments.p2wsh({
        redeem: { output: witnessScript, network: this.network },
        network: this.network,
      }).output!;
    } else {
      // P2PKH address
      paymentScript = bc.payments.p2pkh({
        pubkey: this.publicKey,
        network: this.network,
      }).output!;
    }

    const resp = await this.#fromKey.signBtc({
      sig_kind: {
        Segwit: {
          input_index: this.#inputIndex,
          script_code: `0x${paymentScript.toString("hex")}`,
          value: this.#utxos[this.#inputIndex].value,
          sighash_type: "All",
        },
      },
      tx: tx,
    });

    const signature = resp.data().signature;
    const sigBytes = hexToBytes(signature);
    assert(sigBytes.length === 65, `Unexpected signature length: ${sigBytes.length}`);
    return sigBytes.subarray(0, 64);
  }

  /**
   * Retrieves the public key.
   *
   * @returns {Buffer} - The public key.
   */
  public getPublicKey(): Buffer {
    return this.publicKey;
  }

  /**
   * Signs the transaction input using Schnorr signature (unsupported).
   *
   * @throws Will throw an error as Schnorr signing is not supported.
   */
  public async signSchnorr(): Promise<Buffer> {
    throw new Error("Unsupported: No Schnorr signing implemented");
  }
}
