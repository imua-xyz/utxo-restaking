-- Switch to the database
USE btc_monitor;

-- Drop existing tables
DROP TABLE IF EXISTS t_deposit_btc_txs;
DROP TABLE IF EXISTS t_deposit_exo_txs;
DROP TABLE IF EXISTS t_withdraw_exo_txs;
DROP TABLE IF EXISTS t_withdraw_btc_txs;
DROP TABLE IF EXISTS t_processed_txs;
DROP TABLE IF EXISTS t_scanned_exo_blocks;

-- Re-enable foreign key checks
SET FOREIGN_KEY_CHECKS = 1;