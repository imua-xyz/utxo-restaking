// nonceManager.ts

import crypto from "crypto";

// Generate a unique inbound nonce using block number, transaction ID, vout, and owner's address
export function generateInboundNonce(blockNumber: number, txId: string, vout: number, ownerAddress: string): string {
  // Convert input to lowercase
  const input = `${blockNumber}-${txId}-${vout}-${ownerAddress}`.toLowerCase();
  return crypto.createHash("sha256").update(input).digest("hex");
}
