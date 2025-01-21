// File: types/crossChainTx.ts

import { ethers } from "ethers";

export enum ClientChain {
  EXO = "EXO",
  BTC = "BTC",
  DOGE = "DOGE",
}

export const ClientChainId: Record<ClientChain, number> = {
  [ClientChain.EXO]: 0,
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
  clientTxId: Uint8Array | string; // client chain tx id(bytes32)
  clientAddress: Uint8Array | string; // The address of the depositor on the source chain
  exocoreAddress: string; // The address of the depositor on the Exocore chain
  operator: string; // The operator to delegate to, would only deposit to exocore address if operator is empty
  amount: ethers.BigNumberish; // Deposit amount
}

export const StakeMsgSchema = [
  { name: "clientChainId", type: "uint8" },
  { name: "nonce", type: "uint64" },
  { name: "clientTxId", type: "bytes32" },
  { name: "clientAddress", type: "bytes" },
  { name: "exocoreAddress", type: "address" },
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

  // Optional: Bitcoin transaction tag
  btcTxTag?: string;

  // Optional: Btc address of the depositor
  depositorClientChainAddr?: string;

  // Optional: Exocore address of the depositor
  depositorExoAddr?: string;

  // Optional: Btc address of the withdrawer
  withdrawerClientChainAddr?: string;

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
