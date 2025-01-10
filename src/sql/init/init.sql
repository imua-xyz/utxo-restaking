-- Create database if it doesn't exist
CREATE DATABASE IF NOT EXISTS btc_monitor;

-- Switch to the newly created database
USE btc_monitor;

-- Create user with mysql_native_password authentication
CREATE USER IF NOT EXISTS 'btcuser'@'%' IDENTIFIED WITH mysql_native_password BY 'new_secure_password';

-- Grant all privileges to the new user
GRANT ALL PRIVILEGES ON btc_monitor.* TO 'btcuser'@'%';

-- Refresh privileges
FLUSH PRIVILEGES;

-- Set character set and collation
SET NAMES utf8mb4;
SET FOREIGN_KEY_CHECKS = 0;

-- Table: t_deposit_btc_txs
-- Purpose: Stores information about Bitcoin deposit transactions
DROP TABLE IF EXISTS `t_deposit_btc_txs`;
CREATE TABLE `t_deposit_btc_txs` (
    `id` INT AUTO_INCREMENT PRIMARY KEY,
    `nonce` BIGINT UNSIGNED NOT NULL,
    `tx_tag` VARCHAR(255) NOT NULL,
    `tx_id` VARCHAR(255) NOT NULL,
    `vout` INT NOT NULL,
    `from_chain` VARCHAR(50) NOT NULL,
    `to_chain` VARCHAR(50) NOT NULL,
    `from_address` VARCHAR(255) NOT NULL,
    `to_address` VARCHAR(255) NOT NULL,
    `vault_address` VARCHAR(255) NOT NULL,
    `amount` BIGINT UNSIGNED NOT NULL,  -- in satoshis
    `fee` BIGINT UNSIGNED NOT NULL,     -- in satoshis
    `tx_time` DATETIME NOT NULL,
    `status` ENUM('pending', 'processing','success', 'failed') NOT NULL,
    `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY `idx_nonce` (`nonce`),
    UNIQUE KEY `idx_tx_tag` (`tx_tag`),
    UNIQUE KEY `idx_tx_id_vout` (`tx_id`, `vout`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: t_deposit_exo_txs
-- Purpose: Stores information about EXO deposit transactions
DROP TABLE IF EXISTS `t_deposit_exo_txs`;
CREATE TABLE `t_deposit_exo_txs` (
    `id` INT NOT NULL AUTO_INCREMENT,
    `nonce` BIGINT UNSIGNED NOT NULL,
    `tx_id` VARCHAR(255) NOT NULL,
    `tx_tag` VARCHAR(255) NOT NULL,
    `tx_data` TEXT NOT NULL,
    `block_number` INT NOT NULL,
    `status` ENUM('pending','success','failed') NOT NULL,
    `updated_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (`id`),
    UNIQUE KEY `idx_nonce` (`nonce`),
    UNIQUE KEY `idx_tx_id` (`tx_id`),
    UNIQUE KEY `idx_tx_tag` (`tx_tag`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: t_withdraw_exo_txs
-- Purpose: Stores information about EXO withdrawal transactions
DROP TABLE IF EXISTS `t_withdraw_exo_txs`;
CREATE TABLE `t_withdraw_exo_txs` (
    `id` INT AUTO_INCREMENT PRIMARY KEY,
    `nonce` BIGINT UNSIGNED NOT NULL,
    `tx_tag` VARCHAR(255) NOT NULL,
    `tx_id` VARCHAR(255) NOT NULL,
    `from_chain` VARCHAR(50) NOT NULL,
    `to_chain` VARCHAR(50) NOT NULL,
    `from_address` VARCHAR(255) NOT NULL,
    `to_address` VARCHAR(255) NOT NULL,
    `amount` DECIMAL(65, 18) NOT NULL,
    `fee` DECIMAL(65, 18) NOT NULL,
    `tx_time` DATETIME NOT NULL,
    `status` ENUM('pending', 'processing','success', 'failed') NOT NULL,
    `type` ENUM('undefined','pricipal', 'reward') NOT NULL,
    `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY `idx_nonce` (`nonce`),
    UNIQUE KEY `idx_tx_tag` (`tx_tag`),
    UNIQUE KEY `idx_tx_id` (`tx_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: t_withdraw_btc_txs
-- Purpose: Stores information about Bitcoin withdrawal transactions
DROP TABLE IF EXISTS `t_withdraw_btc_txs`;
CREATE TABLE `t_withdraw_btc_txs` (
    `id` INT AUTO_INCREMENT PRIMARY KEY,
    `nonce` BIGINT UNSIGNED NOT NULL,
    `tx_tag` VARCHAR(255) NOT NULL,
    `tx_id` VARCHAR(255) NOT NULL,
    `tx_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    `status` ENUM('pending', 'processing','success', 'failed') NOT NULL,
    `type` ENUM('undefined','principal', 'reward') NOT NULL,
    `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY `idx_nonce` (`nonce`),
    UNIQUE KEY `idx_tx_tag` (`tx_tag`),
    UNIQUE KEY `idx_tx_id` (`tx_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: t_processed_txs
-- Purpose: Keeps track of processed transactions to avoid duplication
DROP TABLE IF EXISTS `t_processed_txs`;
CREATE TABLE `t_processed_txs` (
    `id` INT AUTO_INCREMENT PRIMARY KEY,
    `txid` VARCHAR(255) NOT NULL,
    `vout` INT NOT NULL,
    `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: t_scanned_exo_blocks
-- Purpose: Tracks the last scanned EXO block to resume scanning from the correct point
DROP TABLE IF EXISTS `t_scanned_exo_blocks`;
CREATE TABLE `t_scanned_exo_blocks` (
    `id` INT AUTO_INCREMENT PRIMARY KEY,
    `block_number` BIGINT NOT NULL,
    `updated_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Re-enable foreign key checks
SET FOREIGN_KEY_CHECKS = 1;
