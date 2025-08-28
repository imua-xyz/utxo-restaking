import { CrossChainTxSrv } from "../../service/crosschain.tx";
import { DBHelper } from "../../utils/dbhelper";
import { ethers } from "ethers";
import { SignatureImuaSrv } from "../../service/signature.imua";
import { ClientChain, CrossChainTx, Status } from "../../types/crossChainTxTypes";

// Mock dependencies
jest.mock("ethers");
jest.mock("../../utils/dbhelper");
jest.mock("../../service/signature.imua");

describe("CrossChainTxSrv", () => {
  beforeAll(async () => {
    await DBHelper["init"]();
  });
  afterAll(() => {
    setTimeout(() => process.exit(1), 6000);
  });

  let crossChainTxSrv: CrossChainTxSrv;
  let mockDBHelper: jest.Mocked<typeof DBHelper>;
  let mockEthers: jest.Mocked<typeof ethers>;
  let mockSignatureImuaSrv: jest.Mocked<typeof SignatureImuaSrv>;

  beforeEach(() => {
    jest.clearAllMocks();
    mockDBHelper = DBHelper as jest.Mocked<typeof DBHelper>;
    mockEthers = ethers as jest.Mocked<typeof ethers>;
    mockSignatureImuaSrv = SignatureImuaSrv as jest.Mocked<typeof SignatureImuaSrv>;

    crossChainTxSrv = new CrossChainTxSrv(300, 3000, 1000);
  });

  const createMockTx = (overrides: Partial<CrossChainTx> = {}): CrossChainTx => ({
    nonce: 1n,
    txId: "b2c4366e29da536bd1ca5ac1790ba1d3a5e706a2b5e2674dee2678a669432ffc",
    fromChain: ClientChain.BTC,
    toChain: ClientChain.IMUA,
    fromAddress: "tb1pdwf5ar0kxr2sdhxw28wqhjwzynzlkdrqlgx8ju3sr02hkldqmlfspm0mmh",
    toAddress: "tb1qqytgqkzvg48p700s46n57wfgaf04h7ca5m03qcschaawv9qqw2vsp67ku4",
    vaultAddress: "tb1qpgk5kcsyh5vem49n4dsw8r7x20s42w0p27p0km",
    amount: 1n * 10n ** 18n,
    fee: 100_000_000n,
    status: Status.Pending,
    txTime: new Date(),
    ...overrides,
  });
  describe("getDepositPendingTransactions", () => {
    it("should return pending deposit transactions", async () => {
      const mockRows = [
        createMockTx({ txId: "b2c4366e29da536bd1ca5ac1790ba1d3a5e706a2b5e2674dee2678a669432ffc" }),
        createMockTx({ txId: "102f5578c65f78cda5b1c4b35b58281b66c27a4929bb4f938fd15fa8f2d1c58b" }),
      ];
      mockDBHelper.queryMysql.mockResolvedValue(mockRows);

      const result = await (crossChainTxSrv as any).getDepositPendingTransactions();

      console.log(result);
      expect(result.length).toBe(2);
      // expect(result[0].txId).toBe('b2c4366e29da536bd1ca5ac1790ba1d3a5e706a2b5e2674dee2678a669432ffc-3');
      // expect(result[1].txId).toBe('102f5578c65f78cda5b1c4b35b58281b66c27a4929bb4f938fd15fa8f2d1c58b-1');
      // expect(mockDBHelper.queryMysql).toHaveBeenCalledWith(
      //   "SELECT * FROM" + " t_deposit_btc_txs WHERE status = ? AND to_address = ?",
      //   [Status.Pending, "tb1qpgk5kcsyh5vem49n4dsw8r7x20s42w0p27p0km"],
      // );
    });

    it("should handle database errors", async () => {
      mockDBHelper.queryMysql.mockRejectedValue(new Error("DB Error"));

      const result = await (crossChainTxSrv as any).getDepositPendingTransactions();

      expect(result).toEqual([]);
    });
  });

  describe("processDepositTransaction", () => {
    it("should process BTC to IMUA transaction", async () => {
      const mockTx = createMockTx();

      jest.spyOn(crossChainTxSrv as any, "processBtcToImua").mockResolvedValue(undefined);
      jest.spyOn(crossChainTxSrv as any, "updateTransactionStatus").mockResolvedValue(undefined);

      await (crossChainTxSrv as any).processDepositTransaction(mockTx);

      expect((crossChainTxSrv as any).processBtcToImua).toHaveBeenCalledWith(mockTx);
      expect((crossChainTxSrv as any).updateTransactionStatus).toHaveBeenCalledWith(
        mockTx.txId,
        Status.Processing,
        "deposit",
        "btc",
      );
    });

    it("should handle unsupported chain combinations", async () => {
      const mockTx = createMockTx({ fromChain: ClientChain.IMUA, toChain: ClientChain.BTC });

      jest.spyOn(crossChainTxSrv as any, "updateTransactionStatus").mockResolvedValue(undefined);

      await (crossChainTxSrv as any).processDepositTransaction(mockTx);

      expect((crossChainTxSrv as any).updateTransactionStatus).toHaveBeenCalledWith(
        mockTx.txId,
        Status.Failed,
        "deposit",
        "btc",
      );
    });
  });

  describe("processBtcToImua", () => {
    it("should process BTC to IMUA transaction successfully", async () => {
      const mockTx = createMockTx();

      jest.spyOn(crossChainTxSrv as any, "verifyBtcTransaction").mockResolvedValue(true);
      jest.spyOn(crossChainTxSrv as any, "sendImuaTransaction").mockResolvedValue(undefined);

      await (crossChainTxSrv as any).processBtcToImua(mockTx);

      expect((crossChainTxSrv as any).verifyBtcTransaction).toHaveBeenCalledWith(mockTx);
      expect((crossChainTxSrv as any).sendImuaTransaction).toHaveBeenCalledWith(mockTx);
    });

    it("should throw error if BTC transaction verification fails", async () => {
      const mockTx = createMockTx();

      jest.spyOn(crossChainTxSrv as any, "verifyBtcTransaction").mockResolvedValue(false);

      await expect((crossChainTxSrv as any).processBtcToImua(mockTx)).rejects.toThrow(
        "BTC transaction verification failed",
      );
    });
  });

  describe("sendImuaTransaction", () => {
    it("should send IMUA transaction successfully", async () => {
      const mockTx = createMockTx();

      const mockSignedTx = "signedTx";
      const mockTxResponse = { wait: jest.fn().mockResolvedValue({ hash: "txHash" }) };

      jest.spyOn(crossChainTxSrv as any, "prepareDepositTransactionData").mockResolvedValue("txData");
      (mockSignatureImuaSrv.prototype.getLocalWallet as jest.Mock).mockReturnValue({ address: "walletAddress" });
      (mockSignatureImuaSrv.prototype.signTransaction as jest.Mock).mockResolvedValue(mockSignedTx);
      (mockSignatureImuaSrv.prototype.sendTransaction as jest.Mock).mockResolvedValue(mockTxResponse);
      jest.spyOn(crossChainTxSrv as any, "updateTransactionStatus").mockResolvedValue(undefined);
      jest.spyOn(crossChainTxSrv as any, "storeImuaTransaction").mockResolvedValue(undefined);

      await (crossChainTxSrv as any).sendImuaTransaction(mockTx);

      expect(mockSignatureImuaSrv.prototype.signTransaction).toHaveBeenCalled();
      expect(mockSignatureImuaSrv.prototype.sendTransaction).toHaveBeenCalled();
      expect((crossChainTxSrv as any).updateTransactionStatus).toHaveBeenCalledWith(mockTx.txId, Status.Processing);
      expect((crossChainTxSrv as any).storeImuaTransaction).toHaveBeenCalled();
    });

    it("should handle errors during IMUA transaction sending", async () => {
      const mockTx = createMockTx();

      jest.spyOn(crossChainTxSrv as any, "prepareDepositTransactionData").mockRejectedValue(new Error("Prepare error"));

      await expect((crossChainTxSrv as any).sendImuaTransaction(mockTx)).rejects.toThrow("Prepare error");
    });
  });

  describe("getTxStatusByTxId", () => {
    it("should return the status of a transaction", async () => {
      mockDBHelper.queryMysql.mockResolvedValue([{ status: Status.Processing }]);

      const status = await crossChainTxSrv.getTxStatusByTxId(
        "b2c4366e29da536bd1ca5ac1790ba1d3a5e706a2b5e2674dee2678a669432ffc-3",
        "deposit",
        "btc",
      );

      expect(status).toBe(Status.Processing);
      expect(mockDBHelper.queryMysql).toHaveBeenCalledWith("SELECT status FROM t_deposit_btc_txs WHERE tx_tag = ?", [
        "b2c4366e29da536bd1ca5ac1790ba1d3a5e706a2b5e2674dee2678a669432ffc-3",
      ]);
    });

    it("should throw an error if transaction is not found", async () => {
      mockDBHelper.queryMysql.mockResolvedValue([]);

      await expect(
        crossChainTxSrv.getTxStatusByTxId(
          "b2c4366e29da536bd1ca5ac1790ba1d3a5e706a2b5e2674dee2678a669432ffc-3",
          "deposit",
          "btc",
        ),
      ).rejects.toThrow("Transaction not found");
    });
  });

  describe("retryFailedTransaction", () => {
    it("should retry a failed deposit transaction", async () => {
      const mockTx = createMockTx({ status: Status.Failed });

      jest.spyOn(crossChainTxSrv, "getTransactionDetails").mockResolvedValue(mockTx);
      jest.spyOn(crossChainTxSrv as any, "updateTransactionStatus").mockResolvedValue(undefined);
      jest.spyOn(crossChainTxSrv as any, "processDepositTransaction").mockResolvedValue(undefined);

      await crossChainTxSrv.retryFailedTransaction(
        "b2c4366e29da536bd1ca5ac1790ba1d3a5e706a2b5e2674dee2678a669432ffc-3",
        "deposit",
        "btc",
      );

      expect(crossChainTxSrv.getTransactionDetails).toHaveBeenCalledWith(
        "b2c4366e29da536bd1ca5ac1790ba1d3a5e706a2b5e2674dee2678a669432ffc-3",
        "deposit",
        "btc",
      );
      expect((crossChainTxSrv as any).updateTransactionStatus).toHaveBeenCalledWith(
        "b2c4366e29da536bd1ca5ac1790ba1d3a5e706a2b5e2674dee2678a669432ffc-3",
        Status.Pending,
        "deposit",
        "btc",
      );
      expect((crossChainTxSrv as any).processDepositTransaction).toHaveBeenCalledWith(mockTx);
    });

    it("should throw an error if transaction is not failed", async () => {
      const mockTx = createMockTx({ status: Status.Processing });

      jest.spyOn(crossChainTxSrv, "getTransactionDetails").mockResolvedValue(mockTx);

      await expect(
        crossChainTxSrv.retryFailedTransaction(
          "b2c4366e29da536bd1ca5ac1790ba1d3a5e706a2b5e2674dee2678a669432ffc-3",
          "deposit",
          "btc",
        ),
      ).rejects.toThrow("Only failed transactions can be retried");
    });
  });

  describe("cancelTransaction", () => {
    it("should cancel a pending transaction", async () => {
      const mockTx = createMockTx();

      jest.spyOn(crossChainTxSrv, "getTransactionDetails").mockResolvedValue(mockTx);
      jest.spyOn(crossChainTxSrv as any, "updateTransactionStatus").mockResolvedValue(undefined);

      await crossChainTxSrv.cancelTransaction(
        "b2c4366e29da536bd1ca5ac1790ba1d3a5e706a2b5e2674dee2678a669432ffc-3",
        "deposit",
        "btc",
      );

      expect(crossChainTxSrv.getTransactionDetails).toHaveBeenCalledWith(
        "b2c4366e29da536bd1ca5ac1790ba1d3a5e706a2b5e2674dee2678a669432ffc-3",
        "deposit",
        "btc",
      );
      expect((crossChainTxSrv as any).updateTransactionStatus).toHaveBeenCalledWith(
        "b2c4366e29da536bd1ca5ac1790ba1d3a5e706a2b5e2674dee2678a669432ffc-3",
        Status.Failed,
        "deposit",
        "btc",
      );
    });

    it("should throw an error if transaction is not pending or processing", async () => {
      const mockTx = createMockTx({ status: Status.Success });

      jest.spyOn(crossChainTxSrv, "getTransactionDetails").mockResolvedValue(mockTx);

      await expect(
        crossChainTxSrv.cancelTransaction(
          "b2c4366e29da536bd1ca5ac1790ba1d3a5e706a2b5e2674dee2678a669432ffc-3",
          "deposit",
          "btc",
        ),
      ).rejects.toThrow("Only pending or processing transactions can be cancelled");
    });
  });

  // New tests for getTransactionsByStatus
  describe("getTransactionsByStatus", () => {
    it("should return transactions with the specified status", async () => {
      const mockRows = [createMockTx({ status: Status.Pending }), createMockTx({ status: Status.Pending })];
      mockDBHelper.queryMysql.mockResolvedValue(mockRows);
      const result = await crossChainTxSrv.getTxByStatus(Status.Pending, "deposit", "btc");
      expect(result.length).toBe(2);
      expect(result[0].status).toBe(Status.Pending);
      expect(result[1].status).toBe(Status.Pending);
      expect(mockDBHelper.queryMysql).toHaveBeenCalledWith("SELECT * FROM t_deposit_btc_txs WHERE status = ?", [
        Status.Pending,
      ]);
    });
    it("should handle database errors", async () => {
      mockDBHelper.queryMysql.mockRejectedValue(new Error("DB Error"));
      await expect(crossChainTxSrv.getTxByStatus(Status.Pending, "deposit", "btc")).rejects.toThrow("DB Error");
    });
  });
  // New tests for getTransactionHistory
  describe("getTransactionHistory", () => {
    it("should return transaction history for a given address", async () => {
      const address = "tb1pdwf5ar0kxr2sdhxw28wqhjwzynzlkdrqlgx8ju3sr02hkldqmlfspm0mmh";
      const mockRows = [
        createMockTx({ fromAddress: address, txTime: new Date("2021-01-02") }),
        createMockTx({ toAddress: address, txTime: new Date("2021-01-01") }),
      ];
      mockDBHelper.queryMysql.mockResolvedValue(mockRows);
      const result = await crossChainTxSrv.getTransactionHistory(address, "deposit", "btc");

      expect(result.length).toBe(2);
      // expect(result[0].fromAddress == address || result[0].toAddress == address).toBe(true);
      // expect(result[1].fromAddress == address || result[1].toAddress == address).toBe(true);
      expect(mockDBHelper.queryMysql).toHaveBeenCalledWith(
        "SELECT * FROM t_deposit_btc_txs WHERE from_address = ? OR to_address = ? ORDER BY tx_time DESC",
        [address, address],
      );
    });
    it("should handle database errors", async () => {
      const address = "tb1qexampleaddress";
      mockDBHelper.queryMysql.mockRejectedValue(new Error("DB Error"));
      await expect(crossChainTxSrv.getTransactionHistory(address, "deposit", "btc")).rejects.toThrow("DB Error");
    });
  });
  // New tests for getTransactionVolume
  describe("getTransactionVolume", () => {
    it("should return the correct transaction volume", async () => {
      const startDate = new Date("2021-01-01");
      const endDate = new Date("2021-01-31");
      const mockResults = [{ total: 1000 }];
      mockDBHelper.queryMysql.mockResolvedValue(mockResults);
      const volume = await crossChainTxSrv.getTransactionVolume(startDate, endDate, "deposit", "btc");

      expect(volume).toBe(1000);
      expect(mockDBHelper.queryMysql).toHaveBeenCalledWith(
        "SELECT SUM(amount) as total FROM t_deposit_btc_txs WHERE tx_time BETWEEN ? AND ? AND status = ?",
        [startDate, endDate, Status.Success],
      );
    });
    it("should return zero when there is no transaction volume", async () => {
      const startDate = new Date("2021-01-01");
      const endDate = new Date("2021-01-31");
      const mockResults = [{}]; // total is undefined or null
      mockDBHelper.queryMysql.mockResolvedValue(mockResults);
      const volume = await crossChainTxSrv.getTransactionVolume(startDate, endDate, "deposit", "btc");

      expect(volume).toBe(0);
    });
    it("should handle database errors", async () => {
      const startDate = new Date("2021-01-01");
      const endDate = new Date("2021-01-31");
      mockDBHelper.queryMysql.mockRejectedValue(new Error("DB Error"));
      await expect(crossChainTxSrv.getTransactionVolume(startDate, endDate, "deposit", "btc")).rejects.toThrow(
        "DB Error",
      );
    });
  });

  describe("executeBtcTransaction", () => {
    it("should route to execBtcPrincipalTransaction for VAULT_ADDRESS", async () => {
      const tx = createMockTx({
        fromAddress: "vault-address", // Will be mocked in btcConfig
      });

      // Mock btcConfig
      const { btcConfig } = require("../../config/config");
      btcConfig.VAULT_ADDRESS = "vault-address";
      btcConfig.REWARD_VAULT_ADDRESS = "reward-vault-address";

      // Mock the function to return expected txid
      const { execBtcPrincipalTransaction } = require("../../cubist/transaction");
      execBtcPrincipalTransaction.mockResolvedValue("test-txid");

      // Execute
      const result = await (crossChainTxSrv as any).executeBtcTransaction(tx);

      // Verify
      expect(result).toBe("test-txid");
      expect(execBtcPrincipalTransaction).toHaveBeenCalledWith(tx);
    });

    it("should route to execBtcRewardTransaction for REWARD_VAULT_ADDRESS", async () => {
      const tx = createMockTx({
        fromAddress: "reward-vault-address",
      });

      // Mock btcConfig
      const { btcConfig } = require("../../config/config");
      btcConfig.VAULT_ADDRESS = "vault-address";
      btcConfig.REWARD_VAULT_ADDRESS = "reward-vault-address";

      // Mock the function to return expected txid
      const { execBtcRewardTransaction } = require("../../cubist/transaction");
      execBtcRewardTransaction.mockResolvedValue("reward-txid");

      // Execute
      const result = await (crossChainTxSrv as any).executeBtcTransaction(tx);

      // Verify
      expect(result).toBe("reward-txid");
      expect(execBtcRewardTransaction).toHaveBeenCalledWith(tx);
    });

    it("should throw error for unknown fromAddress", async () => {
      const tx = createMockTx({
        fromAddress: "unknown-address",
      });

      // Mock btcConfig
      const { btcConfig } = require("../../config/config");
      btcConfig.VAULT_ADDRESS = "vault-address";
      btcConfig.REWARD_VAULT_ADDRESS = "reward-vault-address";

      // Execute and expect error
      await expect((crossChainTxSrv as any).executeBtcTransaction(tx)).rejects.toThrow(
        "Unknown fromAddress for sending BTC transaction: unknown-address",
      );
    });
  });
});
