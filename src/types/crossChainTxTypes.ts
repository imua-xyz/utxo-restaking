// File: types/crossChainTx.ts

import { ethers } from "ethers";

export enum ClientChain {
  IMUA = "IMUA",
  BTC = "BTC",
  DOGE = "DOGE",
}

export const ClientChainId: Record<ClientChain, number> = {
  [ClientChain.IMUA]: 0,
  [ClientChain.BTC]: 1,
  [ClientChain.DOGE]: 2,
} as const;

export interface PegOutRequest {
  clientChainId: number;
  nonce: number;
  requester: string;
  clientAddress: string; // bytes in Solidity maps to string in TypeScript
  amount: bigint;
  withdrawType: number;
}

export interface StakeMsg {
  clientChainId: number; // ClientChainID
  nonce: number;
  clientTxId: string; // client chain tx id(bytes32 in hex format)
  clientAccountId: string; // Now bytes32 value(bytes32 in hex format)
  clientAccountType: number; // Added field for account type
  imuachainAddress: string; // The address of the depositor on the Imua chain
  operator: string; // The operator(bech32 format) to delegate to, would only deposit to imua address if operator is empty
  amount: bigint;
}

export const StakeMsgSchema = [
  { name: "clientChainId", type: "uint8" },
  { name: "nonce", type: "uint64" },
  { name: "clientTxId", type: "bytes32" },
  { name: "clientAccountId", type: "bytes32" },
  { name: "clientAccountType", type: "uint8" },
  { name: "imuachainAddress", type: "address" },
  { name: "operator", type: "string" },
  { name: "amount", type: "uint256" },
] as const;

/**
 * Interface for cross-chain transactions
 */
export interface CrossChainTx {
  /** Nonce of the transaction */
  nonce: bigint;

  /** Unique identifier: lowercase(txId-vout) */
  txTag: string;

  /** Transaction ID */
  txId: string;

  /** Output index */
  vout?: number;

  /** Source chain */
  fromChain: ClientChain;

  /** Destination chain */
  toChain: ClientChain;

  /** Source address */
  fromAddress: string;

  /** Destination address */
  toAddress: string;

  /** Vault address */
  vaultAddress: string;

  /** Transaction amount */
  amount: bigint;

  /** Transaction fee */
  fee: bigint;

  /** Transaction time */
  txTime: Date;

  /** Transaction status */
  status: string;

  /** Optional: withdraw type: principal or reward */
  type?: string;
}

// Define the structure for event data
export interface EventData {
  clientChainId: string;
  // Token involved in the event
  token?: string;

  // Amount of tokens involved in the event
  amount: string;

  // Updated balance after the event
  updatedBalance: string;

  //Optional: requestId for withdrawpincipal or withdrawreward
  requestId?: string;

  // Optional: Bitcoin transaction id
  clientTxId?: string;

  // Optional: Btc address of the depositor
  depositorClientChainAddr?: string;

  // Optional: Imua address of the depositor
  depositorImAddr?: string;

  // Optional: Btc address of the withdrawer
  withdrawerClientChainAddr?: string;

  // Optional: Imua address of the withdrawer
  withdrawerImAddr?: string;

  // Optional: Imua address of the witness
  witness?: string;

  // Optional: Imua transaction id
  txId?: string;

  // Optional: Imua transaction time
  txTime?: string;
}

// Enum representing the status of a transaction
export enum Status {
  Pending = "pending", // Transaction is pending
  Processing = "processing", // Transaction is being processed
  Success = "success", // Transaction was successful
  Failed = "failed", // Transaction failed
}
