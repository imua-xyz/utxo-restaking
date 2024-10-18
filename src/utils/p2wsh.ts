import * as bc from "bitcoinjs-lib";
import * as crypto from "crypto";

// Function: Convert uncompressed public key to compressed public key
function compressPubKey(pubKey: Buffer): Buffer {
  if (pubKey.length !== 65 || pubKey[0] !== 0x04) {
    throw new Error("Invalid uncompressed public key");
  }
  const x = pubKey.slice(1, 33);
  const y = pubKey.slice(33, 65);
  const prefix = y[y.length - 1] % 2 === 0 ? 0x02 : 0x03;
  return Buffer.concat([Buffer.from([prefix]), x]);
}

// Function: Generate redeem script
function generateRedeemScript(pubkeys: string[], m: number): Buffer {
  const pubkeyBuffers = pubkeys.map((hex) => compressPubKey(Buffer.from(hex.replace(/^0x/, ""), "hex")));
  return bc.payments.p2ms({ m, pubkeys: pubkeyBuffers }).output!;
}

// Function: Compute scripthash for a P2WSH address
function computeP2WSHScripthash(pubkeys: string[], m: number): string {
  const redeemScript = generateRedeemScript(pubkeys, m);
  return crypto.createHash("sha256").update(redeemScript).digest("hex");
}

// Function: Generate P2WSH address
function generateP2WSHAddress(pubkeys: string[], m: number, network: bc.Network): string {
  const redeemScript = generateRedeemScript(pubkeys, m);
  const p2wsh = bc.payments.p2wsh({ redeem: { output: redeemScript }, network });
  return p2wsh.address!;
}

// Function: Validate Bitcoin address
function validateBitcoinAddress(address: string): string {
  try {
    const { prefix, data } = bc.address.fromBech32(address);
    const isValid = (prefix === "tb" || prefix === "bc") && (data.length === 32 || data.length === 20);
    if (isValid) {
      const type = data.length === 32 ? "P2WSH" : "P2WPKH";
      return `${address} is a valid ${type} address`;
    }
    return `${address} is not a valid P2WSH or P2WPKH address`;
  } catch (error) {
    return `${address} is not a valid Bech32 address`;
  }
}

// Example public key array
const pubkeys = [
  "04ab20faac779ab541f6d3ea25669a33a70ed975c843c72b7d303aa2d27f515c2fabca6f243b7b99e3d1a9a2350e1a654c359b4bdca9abe5fd54143acd4b89beb0",
  "04d028cecbbc76f6ce64778f0b9f81c1c5bb72e7524466980e48b1873e84616506520574721b9880deeef3bd566f283ee0e808bd7ef2e03a42550cab666f1eb162",
  "0446b97153afc3d770ca39d946346a5c86be765b303bf54db81f7bcd60cccaaa7f07d778eb6d183f2f527712039d0d96df4253570b5523f3e5e9434a4386ebd163",
];

const m = 2;

// Mainnet or Testnet
const network = bc.networks.testnet; // Replace with bc.networks.bitcoin for mainnet

// Compute scripthash
const scripthash = computeP2WSHScripthash(pubkeys, m);
console.log(`P2WSH scripthash: ${scripthash}`);

// Generate P2WSH address
const p2wshAddress = generateP2WSHAddress(pubkeys, m, network);
console.log(`P2WSH Address: ${p2wshAddress}`);

// Validate the generated P2WSH address
const validationResult = validateBitcoinAddress(p2wshAddress);
console.log(validationResult);
