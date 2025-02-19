import { TransactionRequest, Wallet, ethers } from "ethers";
import { exoChainConfig } from "../config/config";
import { StakeMsg, StakeMsgSchema } from "../types/crossChainTxTypes";
import * as cs from "@cubist-labs/cubesigner-sdk";
import * as csFs from "@cubist-labs/cubesigner-sdk-fs-storage";
import { Signer as CsEthersSigner } from "@cubist-labs/cubesigner-sdk-ethers-v6";

/**
 * Service class for handling transaction signing, supporting both local and remote signing methods.
 * It now includes integration with CubeSigner for secure remote transaction signing.
 */
export class SignatureExoSrv {
  private readonly apiUrl: string;
  private readonly useLocalSigning: boolean;
  private localWallet: Wallet | null = null;
  private cubeSignerClient: cs.CubeSignerClient | null = null;
  private cubeSigner: CsEthersSigner | null = null;

  /**
   * Constructs the SignatureExoSrv.
   * @param {string} apiUrl - The API URL for remote signing (not used for CubeSigner).
   * @param {boolean} [useLocalSigning=false] - Flag to use local signing.  If false, CubeSigner will be used.
   */
  constructor(apiUrl: string, useLocalSigning: boolean = false) {
    this.apiUrl = apiUrl;
    this.useLocalSigning = useLocalSigning;
    if (this.useLocalSigning) {
      this.initializeLocalWallet();
    } else {
      this.initializeCubeSigner().catch((error) => {
        console.error("Failed to initialize CubeSigner:", error);
        // Consider throwing or handling differently based on your application's needs.
        throw new Error("Failed to initialize CubeSigner");
      });
    }
  }

  /**
   * Initializes the local wallet using the private key and provider from exoChainConfig.
   * @private
   */
  private initializeLocalWallet() {
    const privateKey = exoChainConfig.WALLET_PRIV_KEY;
    const provider = new ethers.JsonRpcProvider(exoChainConfig.EXOCORE_RPC);
    this.localWallet = new Wallet(privateKey, provider);
  }

  /**
   * Initializes the CubeSigner client and signer.
   * This method sets up the necessary components for interacting with CubeSigner,
   * including loading the signer session and creating the Ethers.js signer.
   * @private
   * @async
   * @throws {Error} If initialization fails.
   */
  private async initializeCubeSigner() {
    const CUBE_SIGNER_TOKEN = process.env.CUBE_SIGNER_TOKEN ?? csFs.defaultSignerSessionManager();
    this.cubeSignerClient = await cs.CubeSignerClient.create(CUBE_SIGNER_TOKEN);

    // Assuming you have a way to determine the user's Ethereum address (e.g., from configuration or user input).
    // Replace 'FROM_ADDRESS' with the actual address.
    const fromAddress = exoChainConfig.WITNESS_ADDRESS;
    if (!fromAddress) {
        throw new Error("FROM_ADDRESS must be configured for use with CubeSigner.");
    }
    const provider = new ethers.JsonRpcProvider(exoChainConfig.EXOCORE_RPC);
    this.cubeSigner = new CsEthersSigner(fromAddress, this.cubeSignerClient, { provider });
  }

  /**
   * Retrieves the locally initialized wallet.
   * @returns {Wallet | null} The local wallet instance, or null if not initialized.
   */
  public getLocalWallet(): Wallet | null {
    return this.localWallet;
  }

    /**
     * Retrieves the CubeSigner Ethers.js signer instance.
     *
     * @returns {CsEthersSigner | null} The CubeSigner signer instance, or null if not initialized.
     */
    public getCubeSigner(): CsEthersSigner | null {
        return this.cubeSigner;
    }

  /**
   * Signs a transaction.  It either uses the local wallet or CubeSigner, depending on the constructor settings.
   * @param {TransactionRequest} txObject - The transaction object to sign.
   * @returns {Promise<string>} A promise that resolves to the signed transaction as a hexadecimal string.
   * @throws {Error} If signing fails.
   */
  public async signTransaction(txObject: TransactionRequest): Promise<string> {
    if (this.useLocalSigning) {
      return this.signLocalTransaction(txObject);
    } else {
      return this.signCubeSignerTransaction(txObject);
    }
  }

  /**
   * Signs a transaction using the local wallet.
   * @param {TransactionRequest} txObject - The transaction object to sign.
   * @returns {Promise<string>} A promise that resolves to the signed transaction.
   * @throws {Error} If local wallet is not initialized or signing fails.
   * @private
   */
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

    /**
     * Signs a transaction using CubeSigner.
     * @param {TransactionRequest} txObject - The transaction object to sign.
     * @returns {Promise<string>} A promise that resolves to the signed transaction.
     * @throws {Error} If CubeSigner is not initialized or signing fails.
     * @private
     */
    private async signCubeSignerTransaction(txObject: TransactionRequest): Promise<string> {
        if (!this.cubeSigner) {
            throw new Error("CubeSigner is not initialized");
        }
        try {
            return await this.cubeSigner.signTransaction(txObject);
        } catch (error) {
            if (error instanceof Error) {
                throw new Error(`Error signing transaction with CubeSigner: ${error.message}`);
            } else {
                throw new Error("Unknown error occurred during CubeSigner signing");
            }
        }
    }

  /**
   * Sends a transaction using the local wallet.  This method does *not* use CubeSigner, even if configured.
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
     * Sends a transaction using CubeSigner. This method bypasses the local wallet.
     *
     * @param {TransactionRequest} txObject - The transaction object to send.
     * @returns {Promise<ethers.TransactionResponse>} A promise that resolves to the transaction response.
     * @throws {Error} If CubeSigner is not initialized or sending fails.
     */
    async sendCubeSignerTransaction(txObject: TransactionRequest): Promise<ethers.TransactionResponse> {
        if (!this.cubeSigner) {
          throw new Error("CubeSigner is not initialized");
        }
        try {
            const response = await this.cubeSigner.sendTransaction(txObject);
            console.log(`Transaction sent: ${response.hash}`);
            return response;
        } catch (error) {
            if (error instanceof Error) {
                throw new Error(`Error sending transaction with CubeSigner: ${error.message}`);
            } else {
                throw new Error("Unknown error occurred while sending transaction with CubeSigner");
            }
        }
    }


  /**
   * Signs an StakeMsg using ABI encoding and the local wallet.
   * @param {StakeMsg} msg - The interchain message to be signed.
   * @returns {
   * @returns {Promise<string>} A promise that resolves to the signature as a hexadecimal string.
   * @throws {Error} If the local wallet is not initialized.
   */
  async signMessageABI(msg: StakeMsg): Promise<string> {
    if (!this.localWallet) {
      throw new Error("Local wallet is not initialized");
    }

    const abiCoder = new ethers.AbiCoder();
    const encodedMessage = abiCoder.encode(
      StakeMsgSchema.map((field) => field.type),
      StakeMsgSchema.map((field) => {
        const value = msg[field.name as keyof StakeMsg];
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

  /**
    * Converts a signature string to a bytes string representation.
    * This function ensures the signature is in the correct hexadecimal format and length.
    *
    * @param {string} signature - The signature string to convert.
    * @returns {string} The signature as a bytes string.
    * @throws {Error} If the signature format or length is invalid.
    * @private
    */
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
