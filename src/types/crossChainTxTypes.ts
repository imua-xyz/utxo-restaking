// File: types/crossChainTx.ts

import { ethers } from "ethers";

export enum ClientChain {
  IMUA = "IMUA",
  BTC = "BTC",
  DOGE = "DOGE",
  XRP = "XRP",
}

export const ClientChainId: Record<ClientChain, number> = {
  [ClientChain.IMUA]: 0,
  [ClientChain.BTC]: 1,
  [ClientChain.XRP]: 2,
  [ClientChain.DOGE]: 3,
} as const;

export interface PegOutRequest {
  clientChainId: number;
  nonce: number;
  requester: string;
  clientAddress: string; // bytes in Solidity map to string in TypeScript
  amount: bigint;
  withdrawType: number;
}

export interface StakeMsg {
  clientChainId: number; // ClientChainID
  nonce: number;
  clientTxId: Uint8Array | string; // client chain tx id(bytes32)
  clientAddress: Uint8Array | string; // The address of the depositor on the source chain
  imuachainAddress: string; // The address of the depositor on the Imua chain
  operator: string; // The operator to delegate to, would only deposit to imua address if the operator is empty
  amount: ethers.BigNumberish; // Deposit amount
}

export const StakeMsgSchema = [
  { name: "clientChainId", type: "uint8" },
  { name: "nonce", type: "uint64" },
  { name: "clientTxId", type: "bytes32" },
  { name: "clientAddress", type: "bytes" },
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

  /** Optional: validator address for staking delegations */
  validatorAddress?: string;

  /** Optional: withdraw type: principal or reward */
  type?: string;
}

// Define the structure for event data
export interface EventData {
  clientChainId: string;
  // Token involved in the event
  token?: string;

  // Number of tokens involved in the event
  amount?: string;

  // Updated balance after the event
  updatedBalance?: string;

  //Optional: requestId for withdrawpincipal or withdrawreward
  requestId?: string;

  // Optional: clientChain transaction id
  clientTxId?: string;

  // Optional: client address of the depositor
  depositorClientChainAddr?: string;

  // Optional: Imua address of the depositor
  depositorImAddr?: string;

  // Optional:the withdrawal type:principal:1 or reward: 2 type
  withdrawType?: number;
  // Optional: client address of the withdrawer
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
  Success = "success", // The Transaction was successful
  Failed = "failed", // Transaction failed
}
