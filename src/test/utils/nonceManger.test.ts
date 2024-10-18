import { generateInboundNonce } from "../../utils/nonceManager";
jest.setTimeout(60 * 1000);

describe("generateInboundNonce", () => {
  afterAll(() => {
    setTimeout(() => process.exit(1), 6000);
  });
  it("should generate a nonce based on block number, txId, vout, and owner address", () => {
    const blockNumber = 2821538;
    const txId = "b2c4366e29da536bd1ca5ac1790ba1d3a5e706a2b5e2674dee2678a669432ffc";
    const vout = 3;
    const ownerAddress = "tb1qqytgqkzvg48p700s46n57wfgaf04h7ca5m03qcschaawv9qqw2vsp67ku4";

    const nonce = generateInboundNonce(blockNumber, txId, vout, ownerAddress);

    expect(nonce).toBeTruthy();
    expect(nonce.length).toBe(64);
  });

  it("should generate different nonces for different inputs", () => {
    const blockNumber1 = 2821538;
    const txId1 = "b2c4366e29da536bd1ca5ac1790ba1d3a5e706a2b5e2674dee2678a669432ffc";
    const vout1 = 3;
    const ownerAddress1 = "tb1qqytgqkzvg48p700s46n57wfgaf04h7ca5m03qcschaawv9qqw2vsp67ku4";

    const blockNumber2 = 2821538;
    const txId2 = "a7c7c47e11b27a242c9284ca5e050bcc4560145469d49044053d229574101653";
    const vout2 = 0;
    const ownerAddress2 = "tb1qqytgqkzvg48p700s46n57wfgaf04h7ca5m03qcschaawv9qqw2vsp67ku4";

    const nonce1 = generateInboundNonce(blockNumber1, txId1, vout1, ownerAddress1);
    const nonce2 = generateInboundNonce(blockNumber2, txId2, vout2, ownerAddress2);

    expect(nonce1).not.toBe(nonce2);
  });

  it("should generate the same nonce for the same inputs", () => {
    const blockNumber = 2821538;
    const txId = "b2c4366e29da536bd1ca5ac1790ba1d3a5e706a2b5e2674dee2678a669432ffc";
    const vout = 3;
    const ownerAddress = "tb1qqytgqkzvg48p700s46n57wfgaf04h7ca5m03qcschaawv9qqw2vsp67ku4";

    const nonce1 = generateInboundNonce(blockNumber, txId, vout, ownerAddress);
    const nonce2 = generateInboundNonce(blockNumber, txId, vout, ownerAddress);
    console.log("nonce1: ", nonce1, "\nnonce2: ", nonce2);
    expect(nonce1).toBe(nonce2);
  });
});
