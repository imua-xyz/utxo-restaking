// File: types/crossChainTx.ts

import { ethers } from "ethers";

// Chain ID constants
export const CLIENT_BTC_CHAINID = 111;
export const EXOCORE_CHAINID = 2;

export interface InterchainMsg {
  srcChainID: number;
  dstChainID: number;
  srcAddress: Uint8Array | string;
  dstAddress: Uint8Array | string;
  token: string;
  amount: ethers.BigNumberish;
  nonce: number;
  txTag: Uint8Array | string;
  payload: Uint8Array | string;
}

export const InterchainMsgSchema = [
  { name: "srcChainID", type: "uint32" },
  { name: "dstChainID", type: "uint32" },
  { name: "srcAddress", type: "bytes" },
  { name: "dstAddress", type: "bytes" },
  { name: "token", type: "address" },
  { name: "amount", type: "uint256" },
  { name: "nonce", type: "uint64" },
  { name: "txTag", type: "bytes" },
  { name: "payload", type: "bytes" },
] as const;

/**
 * Interface for cross-chain transactions
 */
export interface CrossChainTx {
  /** Unique identifier: lowercase(txId-vout) */
  txTag: string;

  /** Transaction ID */
  txId: string;

  /** Output index */
  vout?: number;

  /** Source chain */
  fromChain: string;

  /** Destination chain */
  toChain: string;

  /** Source address */
  fromAddress: string;

  /** Destination address */
  toAddress: string;

  /** Vault address */
  vaultAddress: string;

  /** Transaction amount */
  amount: string;

  /** Transaction fee */
  fee: string;

  /** Transaction time */
  txTime: Date;

  /** Transaction status */
  status: string;

  /** Optional: withdraw type: principal or reward */
  type?: string;
}

// Define the structure for event data
export interface EventData {
  // Token involved in the event
  token: string;

  // Amount of tokens involved in the event
  amount: string;

  // Updated balance after the event
  updatedBalance: string;

  //Optional: requestId for withdrawpincipal or withdrawreward
  requestId?: string;

  // Optional: Bitcoin transaction tag
  btcTxTag?: string;

  // Optional: Btc address of the depositor
  depositorBtcAddr?: string;

  // Optional: Exocore address of the depositor
  depositorExoAddr?: string;

  // Optional: Btc address of the withdrawer
  withdrawerBtcAddr?: string;

  // Optional: Exocore address of the withdrawer
  withdrawerExoAddr?: string;

  // Optional: Exocore address of the witness
  witness?: string;

  // Optional: Exocore transaction id
  txId?: string;

  // Optional: Exocore transaction time
  txTime?: string;
}

// Enum representing the status of a transaction
export enum Status {
  Pending = "pending", // Transaction is pending
  Processing = "processing", // Transaction is being processed
  Success = "success", // Transaction was successful
  Failed = "failed", // Transaction failed
}
