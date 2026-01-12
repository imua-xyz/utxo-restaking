import { DBHelper } from "../../utils/dbhelper";
jest.setTimeout(60 * 1000);

describe("DBHelper", () => {
  beforeAll(async () => {
    try {
      // Initialize the database connection
      await DBHelper["init"]();
      // Create test table if it doesn't exist
      await DBHelper.queryMysql(`
        CREATE TABLE IF NOT EXISTS test_deposit_btc_txs (
          id INT AUTO_INCREMENT PRIMARY KEY,
          txid VARCHAR(255) NOT NULL,
          vout INT NOT NULL,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);
    } catch (error) {
      console.error("Setup error:", error);
      throw error;
    }
  });

  beforeEach(async () => {
    // Start a transaction before each test
    await DBHelper.queryMysql("START TRANSACTION");
  });
  afterEach(async () => {
    // Rollback the transaction after each test
    await DBHelper.queryMysql("ROLLBACK");
  });

  afterAll(async () => {
    try {
      // Drop the test table
      await DBHelper.queryMysql("DROP TABLE IF EXISTS test_deposit_btc_txs");
      // Close the database connection pool using the new close() method
      await DBHelper.close();
    } catch (error) {
      console.error("Teardown error:", error);
    } finally {
      // Ensure the process exits after all tests
      setTimeout(() => process.exit(), 4000);
    }
  });

  it("should initialize the DBHelper successfully", () => {
    // Check if the database pool is defined
    expect(DBHelper["dbPool"]).toBeDefined();
  });

  it("should execute a query successfully", async () => {
    try {
      // Insert test data
      await DBHelper.queryMysql(`
        INSERT INTO test_deposit_btc_txs (txid, vout) VALUES
        ('txid1', 0),
        ('txid2', 1)
      `);
      // Retrieve and check the inserted data
      const results = await DBHelper.queryMysql("SELECT * FROM test_deposit_btc_txs");
      expect(results.length).toBe(2);
      expect(results).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ txid: "txid1", vout: 0 }),
          expect.objectContaining({ txid: "txid2", vout: 1 }),
        ]),
      );
    } catch (error) {
      console.error("Query error:", error);
      throw error;
    }
  });

  it("should insert and retrieve data successfully", async () => {
    try {
      // Insert a single row
      const insertResult = await DBHelper.queryMysql("INSERT INTO test_deposit_btc_txs (txid, vout) VALUES (?, ?)", [
        "test_txid3",
        2,
      ]);
      expect(insertResult.affectedRows).toBe(1);

      // Retrieve the inserted row and check its contents
      const results = await DBHelper.queryMysql("SELECT * FROM test_deposit_btc_txs WHERE txid = ?", ["test_txid3"]);
      expect(results.length).toBe(1);
      expect(results[0].txid).toBe("test_txid3");
      expect(results[0].vout).toBe(2);
    } catch (error) {
      console.error("Insert/Retrieve error:", error);
      throw error;
    }
  });

  it("should handle query errors", async () => {
    // Test error handling by querying a non-existent table
    await expect(DBHelper.queryMysql("SELECT * FROM non_existent_table")).rejects.toThrow();
  });

  it("should prevent queries after pool is closing", async () => {
    // Set isClosing flag to true to simulate closing state
    DBHelper["isClosing"] = true;

    // Attempt to query should throw an error
    await expect(DBHelper.queryMysql("SELECT 1")).rejects.toThrow("Database pool is closing, cannot execute query");

    // Reset the flag for subsequent tests
    DBHelper["isClosing"] = false;
  });

  it("should allow multiple calls to close() (idempotent)", async () => {
    // Mock the dbPool to avoid actually closing the real pool during test
    const originalPool = DBHelper["dbPool"];
    const mockEnd = jest.fn((callback) => callback(null));
    DBHelper["dbPool"] = { end: mockEnd } as any;
    DBHelper["isClosing"] = false;

    // First call should work
    await DBHelper.close();
    expect(mockEnd).toHaveBeenCalledTimes(1);

    // Second call should not call end() again (idempotent)
    await DBHelper.close();
    expect(mockEnd).toHaveBeenCalledTimes(1);

    // Restore original pool
    DBHelper["dbPool"] = originalPool;
    DBHelper["isClosing"] = false;
  });
});
