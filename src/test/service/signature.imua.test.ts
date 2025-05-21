import { hashMessage } from "ethers/src.ts/hash/message";

jest.setTimeout(60 * 1000);
import { SignatureImuaSrv } from "../../service/signature.imua";
import { TransactionRequest, ethers } from "ethers";
import { imuaChainConfig } from "../../config/config";
import { StakeMsg, StakeMsgSchema, ClientChain, ClientChainId } from "../../types/crossChainTxTypes";
import { parseClientAccount } from "../../utils/bitcoinAddress";
import { parse } from "path";

describe("SignatureImuaSrv", () => {
  let signatureImuaSrv: SignatureImuaSrv;

  afterAll(() => {
    setTimeout(() => process.exit(1), 6000);
  });

  describe("Local signing", () => {
    beforeEach(() => {
      signatureImuaSrv = new SignatureImuaSrv(true);
    });

    it("should sign transaction locally", async () => {
      const txObject: TransactionRequest = {
        to: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", //anvil account[1]
        value: ethers.parseEther("0.55"),
        gasLimit: 21000,
        maxFeePerGas: ethers.parseUnits("20", "gwei"),
        maxPriorityFeePerGas: ethers.parseUnits("1", "gwei"),
      };

      const signedTx = await signatureImuaSrv.signTransaction(txObject);
      expect(signedTx).toMatch(/^0x/);
      expect(signedTx.length).toBeGreaterThanOrEqual(220);
      expect(signedTx.length).toBeLessThanOrEqual(340);
    });

    it("should sign a StakeMsg correctly", async () => {
      const {clientAccountId, clientAccountType} = parseClientAccount("tb1qll4r3nktn7l6ng678g99nzcveusvnsgrmdsyhr");
      const msg: StakeMsg = {
        clientChainId: ClientChainId.BTC,
        clientAccountId: clientAccountId,
        clientAccountType: clientAccountType,
        imuachainAddress: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
        operator: "",
        amount: ethers.parseEther("0.000049"),
        nonce: 1,
        clientTxId: "8ce437d62108cfdd241a78761ef55630873ce075ec4ef3afe710a010bcc4e1b2-1",
      };

      const signature = await signatureImuaSrv.signMessageABI(msg);
      expect(signature).toMatch(/^0x[a-fA-F0-9]{130}$/);

      //verify signature.
      const wallet = signatureImuaSrv.getLocalWallet();
      expect(wallet).not.toBeNull();
      if (wallet) {
        // Prepare values array
        const values = [
          msg.clientChainId,
          ethers.getBytes(msg.clientTxId),
          msg.nonce,
          ethers.getBytes(clientAccountId),
          msg.clientAccountType, // Added clientAccountType
          msg.imuachainAddress,
          msg.operator,
          msg.amount,
        ];

        // Encode parameters and hash them
        const encodedParams = ethers.AbiCoder.defaultAbiCoder().encode(
          StakeMsgSchema.map((field) => field.type), 
          values
        );
        const messageHash = ethers.keccak256(encodedParams);
        const digest = ethers.hashMessage(ethers.getBytes(messageHash));
        console.log(`2 messageHash: ${messageHash}, digest: ${digest}`);
        const recoveredAddress = ethers.verifyMessage(ethers.getBytes(messageHash), signature);
        console.log(`Addresses - Recovered: ${recoveredAddress}, Wallet: ${wallet.address}`);
        expect(recoveredAddress).toBe(wallet.address);
      }
    });

    it("should sign a StakeMsg correctly", async () => {
      const {clientAccountId, clientAccountType} = parseClientAccount("tb1q5xctf2t77uru6nekpq5wluufc6geq8v6agf93u");
      const msg: StakeMsg = {
        clientChainId: 1,
        clientAccountId: clientAccountId,
        clientAccountType: clientAccountType,
        imuachainAddress: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
        operator: "",
        amount: ethers.parseEther("0.000039900000000000"),
        nonce: 1,
        clientTxId: "7df677bced0faa1a2a7278bef0e044c261717657655f437b681cc066848f4937-1",
      };

      const signature = await signatureImuaSrv.signMessageABI(msg);
      expect(signature).toMatch(/^0x[a-fA-F0-9]{130}$/);

      //verify signature.
      const wallet = signatureImuaSrv.getLocalWallet();
      expect(wallet).not.toBeNull();
      if (wallet) {
        // Prepare values array
        const values = [
          msg.clientChainId,
          ethers.getBytes(msg.clientTxId),
          msg.nonce,
          ethers.getBytes(clientAccountId),
          msg.clientAccountType, // Added clientAccountType
          msg.imuachainAddress,
          msg.operator,
          msg.amount,
        ];

        // Encode parameters and hash them
        const encodedParams = ethers.AbiCoder.defaultAbiCoder().encode(
          StakeMsgSchema.map((field) => field.type), 
          values
        );
        const messageHash = ethers.keccak256(encodedParams);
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
      signatureImuaSrv = new SignatureImuaSrv(false);
    });

    it("should attempt to sign transaction remotely", async () => {
      const txObject: TransactionRequest = {
        to: "0x1234567890123456789012345678901234567890",
        value: ethers.parseEther("0.1"),
        gasLimit: 21000,
        maxFeePerGas: ethers.parseUnits("20", "gwei"),
        maxPriorityFeePerGas: ethers.parseUnits("1", "gwei"),
      };

      await expect(signatureImuaSrv.signTransaction(txObject)).rejects.toThrow(/Error signing transaction remotely/);
    });
  });
});
