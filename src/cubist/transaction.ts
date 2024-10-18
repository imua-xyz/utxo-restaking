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

bc.initEccLib(ecc);

/**
 * Executes a Bitcoin transaction for withdrawing principal from a vault address
 * @param {CrossChainTx} tx - The transaction details
 * @returns {Promise<string>} The transaction ID
 */
export async function execBtcPrincipalTransaction(tx: CrossChainTx): Promise<string> {
  // Use information from tx object or transferConfig
  const fromAddress = tx.fromAddress || transferConfig.FROM_ADDRESS;
  const toAddress = tx.toAddress || transferConfig.TO_ADDRESS;

  let amount: number;
  if (tx.amount !== undefined) {
    amount = Math.floor(parseFloat(tx.amount) * 100000000);
    if (amount < btcConfig.DUST_THRESHOLD) {
      return handleError(`Transaction amount must be at least ${btcConfig.DUST_THRESHOLD} satoshis`);
    }
  } else if (transferConfig.AMOUNT !== undefined) {
    amount = transferConfig.AMOUNT;
    if (amount < btcConfig.DUST_THRESHOLD) {
      return handleError(`Transaction amount must be at least ${btcConfig.DUST_THRESHOLD} satoshis`);
    }
  } else {
    return handleError("Transaction amount is not specified");
  }

  try {
    // Create CubeSigner client
    const client = await createCubeSignerClientWithDefault(cubeSignerConfig.CUBE_SIGNER_TOKEN);
    if (!client) {
      return handleError("Failed to create CubeSignerClient");
    }
    // Fetch user session keys
    const keys = await client.sessionKeys();
    const fromKey = keys.find((key) => key.materialId === fromAddress);
    if (!fromKey) {
      return handleError(`Current signer session does not have access to key '${fromAddress}'`);
    }

    // Determine the network
    const network = getNetworkFromAddress(fromKey.materialId);
    const toAddrNet = getNetworkFromAddress(toAddress);
    if (toAddrNet !== network) {
      return handleError(`Cannot transfer funds across networks (from: ${network}, to: ${toAddrNet})`);
    }

    // https://github.com/Blockstream/esplora/blob/master/API.md.
    const baseUrl = btcConfig.BITCOIN_RPC;
    // Initialize PSBT
    const psbt = new bc.Psbt({ network: network });
    psbt.setVersion(2);
    psbt.setLocktime(0);

    // Get fee rate
    const feeRate = await getFeeRate(baseUrl);

    // Collect UTXOs
    let totalSatoshisAvail = 0;
    const allUtxos = await getUtxos(fromKey.materialId, baseUrl);

    // Filter UTXOs based on the fromAddress (vault deposit address)
    const filteredUtxos = await filterUtxosWithChange(allUtxos, toAddress, baseUrl);

    // Add UTXOs to PSBT
    // Determine address type and add UTXOs to PSBT accordingly
    for (const utxo of filteredUtxos.reverse()) {
      await addInputBasedOnAddressType(psbt, utxo, fromAddress);

      totalSatoshisAvail += utxo.value;
      const currentFee = await estimateFee(psbt.inputCount, feeRate);
      console.log(`Found unspent ${utxo.value} satoshis (${utxo.txid}:${utxo.vout}) from ${fromAddress}`);
      if (totalSatoshisAvail >= amount + currentFee) {
        break;
      }
    }

    // Calculate fee
    const fee = await estimateFee(psbt.inputCount, feeRate);

    // Calculate initial change amount
    let satoshisToReturn = totalSatoshisAvail - amount - fee;
    if (satoshisToReturn < 0) {
      return handleError(`Insufficient funds! Available: ${totalSatoshisAvail}, needed: ${amount} + ${fee}`);
    }

    // If change is below dust threshold, add it to the recipient's amount
    if (satoshisToReturn > 0 && satoshisToReturn <= btcConfig.DUST_THRESHOLD) {
      console.log(`Change amount (${satoshisToReturn}) is below dust threshold. Adding to recipient's amount.`);
      amount += satoshisToReturn;
      satoshisToReturn = 0;
    }

    // Add output for recipient
    console.log(`Adding output ${toAddress} -> ${amount} satoshis`);
    psbt.addOutput({
      address: toAddress,
      value: amount,
    });

    // Add change output (if any)
    if (satoshisToReturn > btcConfig.DUST_THRESHOLD) {
      psbt.addOutput({
        address: fromKey.materialId,
        value: satoshisToReturn,
      });
      console.log(`Adding change output ${fromKey.materialId} -> ${satoshisToReturn} satoshis`);
    }

    console.log(`Signing transfer to ${toAddress}: send ${amount}, fee ${fee}, returning ${satoshisToReturn}`);

    // Option 1: Use the PSBT signing endpoint
    const txFromPsbt = await signPsbtWithEndpoint(psbt, fromKey);
    console.log(`Signing transfer to ${toAddress}:  signedPsbt: ${txFromPsbt}`);

    const txid = await postTransaction(baseUrl, txFromPsbt);
    console.log(`Transaction broadcasted with TXID: ${txid}`);

    return txid;
  } catch (error) {
    return handleError(error);
  }
}

/**
 * Executes a Bitcoin transaction for withdrawing rewards from a reward vault address
 * @param {CrossChainTx} tx - The transaction details
 * @returns {Promise<string>} The transaction ID
 */
export async function execBtcRewardTransaction(tx: CrossChainTx): Promise<string> {
  const rewardAddress = btcConfig.REWARD_VAULT_ADDRESS;
  const toAddress = tx.toAddress || transferConfig.TO_ADDRESS;
  const amount = Math.floor(parseFloat(tx.amount) * 100000000);

  if (amount < btcConfig.DUST_THRESHOLD) {
    return handleError(`Transaction amount must be at least ${btcConfig.DUST_THRESHOLD} satoshis`);
  }

  try {
    const client = await createCubeSignerClientWithDefault(cubeSignerConfig.CUBE_SIGNER_TOKEN);
    if (!client) {
      return handleError("Failed to create CubeSignerClient");
    }

    const keys = await client.sessionKeys();
    const rewardKey = keys.find((key) => key.materialId === rewardAddress);
    if (!rewardKey) {
      return handleError(`Current signer session does not have access to key '${rewardAddress}'`);
    }

    const network = getNetworkFromAddress(rewardAddress);
    const toAddrNet = getNetworkFromAddress(toAddress);
    if (toAddrNet !== network) {
      return handleError(`Cannot transfer funds across networks (from: ${network}, to: ${toAddrNet})`);
    }

    const baseUrl = btcConfig.BITCOIN_RPC;
    const psbt = new bc.Psbt({ network: network });
    psbt.setVersion(2);
    psbt.setLocktime(0);

    const feeRate = await getFeeRate(baseUrl);
    const utxos = await getUtxos(rewardAddress, baseUrl);

    let totalSatoshisAvail = 0;
    for (const utxo of utxos) {
      await addInputBasedOnAddressType(psbt, utxo, rewardAddress);
      totalSatoshisAvail += utxo.value;
      const currentFee = await estimateFee(psbt.inputCount, feeRate);
      if (totalSatoshisAvail >= amount + currentFee) {
        break;
      }
    }

    let fee = await estimateFee(psbt.inputCount, feeRate);
    let change = totalSatoshisAvail - amount - fee;

    if (change < 0) {
      return handleError(`Insufficient funds! Available: ${totalSatoshisAvail}, needed: ${amount} + ${fee}`);
    }

    psbt.addOutput({
      address: toAddress,
      value: amount,
    });

    if (change > 0) {
      psbt.addOutput({
        address: rewardAddress,
        value: change,
      });
    }

    console.log(`Signing reward transfer to ${toAddress}: send ${amount}, fee ${fee}, change ${change}`);

    const txFromPsbt = await signPsbtWithEndpoint(psbt, rewardKey);
    const txid = await postTransaction(baseUrl, txFromPsbt);
    console.log(`Reward transaction broadcasted with TXID: ${txid}`);

    return txid;
  } catch (error) {
    return handleError(error);
  }
}

/**
 * Filters Utxos based on specific criteria related to user deposits and vault change.
 *
 * This function examines each Utxo and its corresponding transaction details to determine
 * if it's relevant for processing. It considers two main scenarios:
 * 1. Utxos directly from the user's deposit address to the vault.
 * 2. Utxos where part of the amount was sent to the user and part was returned to the vault as change.
 *
 * @param {Utxo[]} allUtxos - Array of all available Utxos.
 * @param {string} userAddress - The address of the user (deposit address).
 * @param {string} baseUrl - The base URL for the blockchain API.
 * @returns {Promise<Utxo[]>} A promise that resolves to an array of filtered Utxos.
 */
async function filterUtxosWithChange(allUtxos: Utxo[], userAddress: string, baseUrl: string): Promise<Utxo[]> {
  const filteredUtxos: Utxo[] = [];
  // userAddress = "tb1qpgs28w6krzntxdvgvgygwan4md669q7w4wz4yd";
  for (const utxo of allUtxos) {
    //TODO: Collect UTXOs with value <= 3000
    // if (1000 <= utxo.value && utxo.value <= 3000) {
    //   filteredUtxos.push(utxo);
    //   continue;
    // }

    const txDetails = await getTransactionDetails(utxo.txid, baseUrl);

    // Check if any input of this transaction is from the user address (deposit address)
    const isFromUser = txDetails.vin.some((input: any) => input.prevout.scriptpubkey_address === userAddress);

    if (isFromUser) {
      // If the input is from the user address, add this Utxo directly
      filteredUtxos.push(utxo);
    } else {
      // If not from user address, check if the transaction involves both user and vault
      const hasUserOutput = txDetails.vout.some((output: any) => output.scriptpubkey_address === userAddress);
      const hasVaultOutput = txDetails.vout.some(
        (output: any) => output.scriptpubkey_address === btcConfig.VAULT_ADDRESS,
      );

      if (hasUserOutput && hasVaultOutput) {
        // If the transaction involves both user and vault, add this Utxo
        filteredUtxos.push(utxo);
      }
    }
  }

  return filteredUtxos;
}

/**
 * Handles errors in Bitcoin transactions
 * @param {unknown} error - The error to handle
 * @returns {Promise<never>} A rejected promise with the error message
 */
function handleError(error: unknown): Promise<never> {
  let errorMessage: string;
  if (typeof error === "string") {
    // Handle string error messages
    errorMessage = error;
  } else if (error instanceof Error) {
    // Handle Error objects
    errorMessage = error.message;
  } else {
    // Handle unknown error types
    errorMessage = "Unknown error occurred during transaction";
  }
  console.error("Error in Bitcoin transaction:", errorMessage);
  return Promise.reject(new Error(errorMessage));
}
