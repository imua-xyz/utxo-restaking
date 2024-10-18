import superagent from "superagent";
import { TransactionRequest, Wallet, ethers } from "ethers";
import { exoChainConfig } from "../config/config";
import { InterchainMsg, InterchainMsgSchema } from "../types/crossChainTxTypes";

export class SignatureExoSrv {
  private readonly apiUrl: string;
  private readonly useLocalSigning: boolean;
  private localWallet: Wallet | null = null;

  constructor(apiUrl: string, useLocalSigning: boolean = false) {
    this.apiUrl = apiUrl;
    this.useLocalSigning = useLocalSigning;
    if (this.useLocalSigning) {
      this.initializeLocalWallet();
    }
  }

  private initializeLocalWallet() {
    const privateKey = exoChainConfig.WALLET_PRIV_KEY;
    const provider = new ethers.JsonRpcProvider(exoChainConfig.EXOCORE_RPC);
    this.localWallet = new Wallet(privateKey, provider);
  }

  public getLocalWallet(): Wallet | null {
    return this.localWallet;
  }

  public async signTransaction(txObject: TransactionRequest): Promise<string> {
    if (this.useLocalSigning) {
      return this.signLocalTransaction(txObject);
    } else {
      return this.signRemoteTransaction(txObject);
    }
  }

  private async signLocalTransaction(txObject: TransactionRequest): Promise<string> {
    try {
      if (!this.localWallet) {
        throw new Error("Local wallet is not initialized");
      }
      const signedTx = await this.localWallet.signTransaction(txObject);
      return signedTx;
    } catch (error) {
      if (error instanceof Error) {
        throw new Error(`Error signing transaction locally: ${error.message}`);
      } else {
        throw new Error("Unknown error occurred during local signing");
      }
    }
  }

  private async signRemoteTransaction(txObject: TransactionRequest): Promise<string> {
    try {
      const response = await superagent.post(`${this.apiUrl}/sign`).send(txObject).set("Accept", "application/json");

      if (response.ok) {
        return response.body.signedTransaction;
      } else {
        throw new Error(`Failed to sign transaction: ${response.status}`);
      }
    } catch (error) {
      if (error instanceof Error) {
        throw new Error(`Error signing transaction remotely: ${error.message}`);
      } else {
        throw new Error("Unknown error occurred during remote signing");
      }
    }
  }

  /**
   * Sends a transaction using the local wallet.
   * @param {TransactionRequest} txObject - The transaction object to send.
   * @returns {Promise<ethers.TransactionResponse>} A promise that resolves to the transaction response.
   * @throws {Error} If the local wallet is not initialized or if the transaction fails.
   */
  async sendTransaction(txObject: TransactionRequest): Promise<ethers.TransactionResponse> {
    if (!this.localWallet) {
      throw new Error("Local wallet is not initialized");
    }

    try {
      const tx = await this.localWallet.sendTransaction(txObject);
      console.log(`Transaction sent: ${tx.hash}`);
      return tx;
    } catch (error) {
      if (error instanceof Error) {
        throw new Error(`Error sending transaction: ${error.message}`);
      } else {
        throw new Error("Unknown error occurred while sending transaction");
      }
    }
  }

  /**
   * Signs an InterchainMsg using ABI encoding and the local wallet.
   * @param {InterchainMsg} msg - The interchain message to be signed.
   * @returns {Promise<string>} A promise that resolves to the signature as a hexadecimal string.
   * @throws {Error} If the local wallet is not initialized.
   */
  async signMessageABI(msg: InterchainMsg): Promise<string> {
    if (!this.localWallet) {
      throw new Error("Local wallet is not initialized");
    }

    const abiCoder = new ethers.AbiCoder();
    const encodedMessage = abiCoder.encode(
      InterchainMsgSchema.map((field) => field.type),
      InterchainMsgSchema.map((field) => {
        const value = msg[field.name as keyof InterchainMsg];
        if (field.type === "bytes") {
          return value instanceof Uint8Array ? value : ethers.toUtf8Bytes(value as string);
        }
        return value;
      }),
    );

    const messageHash = ethers.keccak256(encodedMessage);
    const signature = await this.localWallet.signMessage(ethers.getBytes(messageHash));

    console.log(`Message Hash: ${messageHash} \nSignature: ${signature}`);
    const signatureBytes = this.signatureToBytes(signature);
    console.log("Signature as bytes:", signatureBytes);

    return signature;
  }

  private signatureToBytes(signature: string): string {
    // Ensure the signature is a valid hexadecimal string
    if (!ethers.isHexString(signature)) {
      throw new Error("Invalid signature format");
    }

    // Add '0x' prefix if it's not already present
    const signatureWithPrefix = signature.startsWith("0x") ? signature : `0x${signature}`;

    // Optional: Verify the correct length (standard Ethereum signature should be 65 bytes long)
    const standardSignatureLength = 65 * 2 + 2; // 65 bytes * 2 hex chars per byte + 2 for "0x"
    if (signatureWithPrefix.length !== standardSignatureLength) {
      throw new Error("Invalid signature length");
    }

    return signatureWithPrefix;
  }
}
