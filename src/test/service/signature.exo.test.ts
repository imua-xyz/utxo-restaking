import { hashMessage } from "ethers/src.ts/hash/message";

jest.setTimeout(60 * 1000);
import { SignatureExoSrv } from "../../service/signature.exo";
import { TransactionRequest, ethers } from "ethers";
import { exoChainConfig } from "../../config/config";
import { StakeMsg, StakeMsgSchema, ClientChain, ClientChainId } from "../../types/crossChainTxTypes";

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

    it("should sign a StakeMsg correctly", async () => {
      const msg: StakeMsg = {
        clientChainId: ClientChainId.BTC,
        clientAddress: "tb1qll4r3nktn7l6ng678g99nzcveusvnsgrmdsyhr",
        exocoreAddress: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
        operator: "",
        amount: ethers.parseEther("0.000049"),
        nonce: 1,
        txTag: "8ce437d62108cfdd241a78761ef55630873ce075ec4ef3afe710a010bcc4e1b2-1",
      };

      const signature = await signatureExoSrv.signMessageABI(msg);
      expect(signature).toMatch(/^0x[a-fA-F0-9]{130}$/);

      //verify signature.
      const wallet = signatureExoSrv.getLocalWallet();
      expect(wallet).not.toBeNull();
      if (wallet) {
        const abiCoder = new ethers.AbiCoder();
        const encodedMessage = abiCoder.encode(
          StakeMsgSchema.map((field) => field.type),
          StakeMsgSchema.map((field) => {
            const value = msg[field.name as keyof StakeMsg];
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

    it("should sign a StakeMsg correctly", async () => {
      const msg: StakeMsg = {
        clientChainId: 1,
        clientAddress: "tb1q5xctf2t77uru6nekpq5wluufc6geq8v6agf93u",
        exocoreAddress: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
        operator: "",
        amount: ethers.parseEther("0.000039900000000000"),
        nonce: 1,
        txTag: "7df677bced0faa1a2a7278bef0e044c261717657655f437b681cc066848f4937-1",
      };

      const signature = await signatureExoSrv.signMessageABI(msg);
      expect(signature).toMatch(/^0x[a-fA-F0-9]{130}$/);

      //verify signature.
      const wallet = signatureExoSrv.getLocalWallet();
      expect(wallet).not.toBeNull();
      if (wallet) {
        const abiCoder = new ethers.AbiCoder();
        const encodedMessage = abiCoder.encode(
          StakeMsgSchema.map((field) => field.type),
          StakeMsgSchema.map((field) => {
            const value = msg[field.name as keyof StakeMsg];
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
