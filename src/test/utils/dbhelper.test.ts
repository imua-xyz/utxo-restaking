import { DBHelper } from '../../utils/dbhelper';

jest.setTimeout(60 * 1000);

describe('DBHelper', () => {
  beforeAll(async () => {
    try {
      // Initialize the database connection (now using public API)
      await DBHelper.init();

      // Create test table if it doesn't exist
      await DBHelper.queryMysql(`
        CREATE TABLE IF NOT EXISTS test_deposit_doge_txs (
          id INT AUTO_INCREMENT PRIMARY KEY,
          txid VARCHAR(255) NOT NULL,
          vout INT NOT NULL,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);
    } catch (error) {
      console.error('Setup error:', error);
      throw error;
    }
  });

  beforeEach(async () => {
    // Start a transaction before each test
    await DBHelper.queryMysql('START TRANSACTION');
  });

  afterEach(async () => {
    // Rollback the transaction after each test
    await DBHelper.queryMysql('ROLLBACK');
  });

  afterAll(async () => {
    try {
      // Drop the test table
      await DBHelper.queryMysql('DROP TABLE IF EXISTS test_deposit_doge_txs');
      // Close the database connection pool using public API
      await DBHelper.close();
    } catch (error) {
      console.error('Teardown error:', error);
    }
    // Let Jest handle process exit naturally
  });

  it('should initialize the DBHelper successfully', async () => {
    // Test that we can execute a query (indicates successful initialization)
    const result = await DBHelper.queryMysql('SELECT 1 AS test');
    expect(result).toBeDefined();
    expect(result[0].test).toBe(1);
  });

  it('should execute a query successfully', async () => {
    try {
      // Insert test data
      await DBHelper.queryMysql(`
        INSERT INTO test_deposit_doge_txs (txid, vout) VALUES
        ('txid1', 0),
        ('txid2', 1)
      `);

      // Retrieve and check the inserted data
      const results = await DBHelper.queryMysql('SELECT * FROM test_deposit_doge_txs');
      expect(results.length).toBe(2);
      expect(results).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ txid: 'txid1', vout: 0 }),
          expect.objectContaining({ txid: 'txid2', vout: 1 }),
        ]),
      );
    } catch (error) {
      console.error('Query error:', error);
      throw error;
    }
  });

  it('should insert and retrieve data successfully', async () => {
    try {
      // Insert a single row
      const insertResult = await DBHelper.queryMysql('INSERT INTO test_deposit_doge_txs (txid, vout) VALUES (?, ?)', [
        'test_txid3',
        2,
      ]);
      expect(insertResult.affectedRows).toBe(1);

      // Retrieve the inserted row and check its contents
      const results = await DBHelper.queryMysql('SELECT * FROM test_deposit_doge_txs WHERE txid = ?', ['test_txid3']);
      expect(results.length).toBe(1);
      expect(results[0].txid).toBe('test_txid3');
      expect(results[0].vout).toBe(2);
    } catch (error) {
      console.error('Insert/Retrieve error:', error);
      throw error;
    }
  });

  it('should handle query errors', async () => {
    // Test error handling by querying a non-existent table
    await expect(DBHelper.queryMysql('SELECT * FROM non_existent_table')).rejects.toThrow();
  });

  it('should support query timeout', async () => {
    // Test that queries can have custom timeout
    // Using a very short timeout on a simple query should still succeed
    const result = await DBHelper.queryMysql('SELECT 1 AS test', [], 1000);
    expect(result[0].test).toBe(1);
  });

  it('should allow multiple calls to init (idempotent)', async () => {
    // Multiple calls to init should be safe and not create duplicate pools
    await DBHelper.init();
    await DBHelper.init();
    await DBHelper.init();

    // Should still work normally
    const result = await DBHelper.queryMysql('SELECT 1 AS test');
    expect(result[0].test).toBe(1);
  });

  it('should handle parameterized queries correctly', async () => {
    // Test SQL injection protection via parameterized queries
    const maliciousTxid = "'; DROP TABLE test_deposit_doge_txs; --";

    await DBHelper.queryMysql('INSERT INTO test_deposit_doge_txs (txid, vout) VALUES (?, ?)', [maliciousTxid, 0]);

    const results = await DBHelper.queryMysql('SELECT * FROM test_deposit_doge_txs WHERE txid = ?', [maliciousTxid]);
    expect(results.length).toBe(1);
    expect(results[0].txid).toBe(maliciousTxid);

    // Table should still exist (SQL injection was prevented)
    const tableCheck = await DBHelper.queryMysql('SELECT COUNT(*) as count FROM test_deposit_doge_txs');
    expect(tableCheck[0].count).toBeGreaterThanOrEqual(1);
  });
});
