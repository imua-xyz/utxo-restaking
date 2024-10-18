import * as bitcoin from "bitcoinjs-lib";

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

/**
 * Retrieves the multisig configuration for a given address
 * @param {string} address - The multisig address
 * @returns {MultisigConfig} The multisig configuration
 */
function getMultisigConfig(address: string): MultisigConfig {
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
export function getMultisigWitnessScript(address: string): Buffer {
  // For P2WSH, the witness script is the same as the redeem script
  return getMultisigRedeemScript(address);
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
