import { hashMessage } from "ethers/src.ts/hash/message";

jest.setTimeout(60 * 1000);
import { SignatureExoSrv } from "../../service/signature.exo";
import { TransactionRequest, ethers } from "ethers";
import { exoChainConfig } from "../../config/config";
import { InterchainMsg, InterchainMsgSchema, CLIENT_BTC_CHAINID, EXOCORE_CHAINID } from "../../types/crossChainTxTypes";

describe("SignatureExoSrv", () => {
  const apiUrl = exoChainConfig.EXOCORE_RPC;
  let signatureExoSrv: SignatureExoSrv;

  afterAll(() => {
    setTimeout(() => process.exit(1), 6000);
  });

  describe("Local signing", () => {
    beforeEach(() => {
      signatureExoSrv = new SignatureExoSrv(apiUrl, true);
    });

    it("should sign transaction locally", async () => {
      const txObject: TransactionRequest = {
        to: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", //anvil account[1]
        value: ethers.parseEther("0.55"),
        gasLimit: 21000,
        maxFeePerGas: ethers.parseUnits("20", "gwei"),
        maxPriorityFeePerGas: ethers.parseUnits("1", "gwei"),
      };

      const signedTx = await signatureExoSrv.signTransaction(txObject);
      expect(signedTx).toMatch(/^0x/);
      expect(signedTx.length).toBeGreaterThanOrEqual(220);
      expect(signedTx.length).toBeLessThanOrEqual(340);
    });

    it("should sign an bech32 InterchainMsg correctly", async () => {
      const msg: InterchainMsg = {
        srcChainID: CLIENT_BTC_CHAINID,
        dstChainID: EXOCORE_CHAINID,
        srcAddress: "tb1p43yswl96qlz9v9m6wtvv9c7s0jv7g6dktwfcuzle6nflyyhrqhpqtdacpy",
        dstAddress: "tb1qqytgqkzvg48p700s46n57wfgaf04h7ca5m03qcschaawv9qqw2vsp67ku4",
        token: "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599",
        amount: ethers.parseEther("0.000049"),
        nonce: 1,
        txTag: "102f5578c65f78cda5b1c4b35b58281b66c27a4929bb4f938fd15fa8f2d1c58b-1",
        payload: "0x",
      };

      const signature = await signatureExoSrv.signMessageABI(msg);
      expect(signature).toMatch(/^0x[a-fA-F0-9]{130}$/);

      //verify signature.
      const wallet = signatureExoSrv.getLocalWallet();
      expect(wallet).not.toBeNull();
      if (wallet) {
        const abiCoder = new ethers.AbiCoder();
        const encodedMessage = abiCoder.encode(
          InterchainMsgSchema.map((field) => field.type),
          InterchainMsgSchema.map((field) => {
            const value = msg[field.name as keyof InterchainMsg];
            return field.type === "bytes" ? ethers.toUtf8Bytes(value as string) : value;
          }),
        );
        const messageHash = ethers.keccak256(encodedMessage);
        const digest = ethers.hashMessage(ethers.getBytes(messageHash));
        console.log(`2 messageHash: ${messageHash}, digest: ${digest}`);
        const recoveredAddress = ethers.verifyMessage(ethers.getBytes(messageHash), signature);
        console.log(`Addresses - Recovered: ${recoveredAddress}, Wallet: ${wallet.address}`);
        expect(recoveredAddress).toBe(wallet.address);
      }
    });

    it("should sign an bech32m InterchainMsg correctly", async () => {
      const msg: InterchainMsg = {
        srcChainID: 1,
        dstChainID: 2,
        srcAddress: "tb1pdwf5ar0kxr2sdhxw28wqhjwzynzlkdrqlgx8ju3sr02hkldqmlfspm0mmh",
        dstAddress: "tb1qqytgqkzvg48p700s46n57wfgaf04h7ca5m03qcschaawv9qqw2vsp67ku4",
        token: "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599",
        amount: ethers.parseEther("0.000039900000000000"),
        nonce: 1,
        txTag: "b2c4366e29da536bd1ca5ac1790ba1d3a5e706a2b5e2674dee2678a669432ffc-3",
        payload: "0x",
      };

      const signature = await signatureExoSrv.signMessageABI(msg);
      expect(signature).toMatch(/^0x[a-fA-F0-9]{130}$/);

      //verify signature.
      const wallet = signatureExoSrv.getLocalWallet();
      expect(wallet).not.toBeNull();
      if (wallet) {
        const abiCoder = new ethers.AbiCoder();
        const encodedMessage = abiCoder.encode(
          InterchainMsgSchema.map((field) => field.type),
          InterchainMsgSchema.map((field) => {
            const value = msg[field.name as keyof InterchainMsg];
            return field.type === "bytes" ? ethers.toUtf8Bytes(value as string) : value;
          }),
        );
        const messageHash = ethers.keccak256(encodedMessage);
        const digest = ethers.hashMessage(ethers.getBytes(messageHash));
        console.log(`2 messageHash: ${messageHash}, digest: ${digest}`);
        const recoveredAddress = ethers.verifyMessage(ethers.getBytes(messageHash), signature);
        console.log(`Addresses - Recovered: ${recoveredAddress}, Wallet: ${wallet.address}`);
        expect(recoveredAddress).toBe(wallet.address);
      }
    });
  });

  describe("Remote signing", () => {
    beforeEach(() => {
      signatureExoSrv = new SignatureExoSrv(apiUrl, false);
    });

    it("should attempt to sign transaction remotely", async () => {
      const txObject: TransactionRequest = {
        to: "0x1234567890123456789012345678901234567890",
        value: ethers.parseEther("0.1"),
        gasLimit: 21000,
        maxFeePerGas: ethers.parseUnits("20", "gwei"),
        maxPriorityFeePerGas: ethers.parseUnits("1", "gwei"),
      };

      await expect(signatureExoSrv.signTransaction(txObject)).rejects.toThrow(/Error signing transaction remotely/);
    });
  });
});
