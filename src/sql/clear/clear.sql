-- Switch to the database
USE btc_monitor;

-- Disable foreign key checks while truncating
SET FOREIGN_KEY_CHECKS = 0;

-- Clear all tables
TRUNCATE TABLE t_deposit_btc_txs;
TRUNCATE TABLE t_deposit_exo_txs;
TRUNCATE TABLE t_withdraw_exo_txs;
TRUNCATE TABLE t_withdraw_btc_txs;
TRUNCATE TABLE t_processed_txs;
TRUNCATE TABLE t_scanned_exo_blocks;

-- Re-enable foreign key checks
SET FOREIGN_KEY_CHECKS = 1;

-- Verify tables are empty
SELECT 'deposit_btc_txs' as table_name, COUNT(*) as count FROM t_deposit_btc_txs
UNION ALL
SELECT 'deposit_exo_txs', COUNT(*) FROM t_deposit_exo_txs
UNION ALL
SELECT 'withdraw_exo_txs', COUNT(*) FROM t_withdraw_exo_txs
UNION ALL
SELECT 'withdraw_btc_txs', COUNT(*) FROM t_withdraw_btc_txs
UNION ALL
SELECT 'processed_txs', COUNT(*) FROM t_processed_txs
UNION ALL
SELECT 'scanned_exo_blocks', COUNT(*) FROM t_scanned_exo_blocks;