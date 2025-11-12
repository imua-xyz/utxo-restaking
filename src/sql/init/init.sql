-- Create database if it doesn't exist
CREATE DATABASE IF NOT EXISTS btc_monitor;

-- Switch to the newly created database
USE btc_monitor;

-- Create user with mysql_native_password authentication
CREATE USER IF NOT EXISTS 'btcuser'@'%' IDENTIFIED BY 'new_secure_password';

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
    `validator_address` VARCHAR(255) DEFAULT NULL,  -- Optional validator address for staking delegations
    `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY `idx_nonce` (`nonce`),
    UNIQUE KEY `idx_tx_id_vout` (`tx_id`, `vout`),
    INDEX `idx_validator_address` (`validator_address`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: t_deposit_imua_txs
-- Purpose: Stores information about IMUA deposit transactions
DROP TABLE IF EXISTS `t_deposit_imua_txs`;
CREATE TABLE `t_deposit_imua_txs` (
    `id` INT NOT NULL AUTO_INCREMENT,
    `nonce` BIGINT UNSIGNED NOT NULL,
    `tx_id` VARCHAR(255) NOT NULL,
    `tx_data` TEXT NOT NULL,
    `block_number` INT NOT NULL,
    `status` ENUM('pending','success','failed') NOT NULL,
    `updated_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (`id`),
    UNIQUE KEY `idx_nonce` (`nonce`),
    UNIQUE KEY `idx_tx_id` (`tx_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: t_withdraw_imua_txs
-- Purpose: Stores information about IMUA withdrawal transactions
DROP TABLE IF EXISTS `t_withdraw_imua_txs`;
CREATE TABLE `t_withdraw_imua_txs` (
    `id` INT AUTO_INCREMENT PRIMARY KEY,
    `nonce` BIGINT UNSIGNED NOT NULL,
    `tx_id` VARCHAR(255) NOT NULL,
    `from_chain` VARCHAR(50) NOT NULL,
    `to_chain` VARCHAR(50) NOT NULL,
    `from_address` VARCHAR(255) NOT NULL,
    `to_address` VARCHAR(255) NOT NULL,
    `amount` BIGINT UNSIGNED NOT NULL,
    `fee` BIGINT UNSIGNED NOT NULL,
    `tx_time` DATETIME NOT NULL,
    `status` ENUM('pending', 'processing','success', 'failed') NOT NULL,
    `type` ENUM('undefined','principal', 'reward') NOT NULL,
    `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY `idx_nonce` (`nonce`),
    UNIQUE KEY `idx_tx_id` (`tx_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: t_withdraw_btc_txs
-- Purpose: Stores information about Bitcoin withdrawal transactions
DROP TABLE IF EXISTS `t_withdraw_btc_txs`;
CREATE TABLE `t_withdraw_btc_txs` (
    `id` INT AUTO_INCREMENT PRIMARY KEY,
    `nonce` BIGINT UNSIGNED NOT NULL,
    `tx_id` VARCHAR(255) NULL,
    `tx_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    `status` ENUM('pending', 'processing','success', 'failed') NOT NULL,
    `type` ENUM('undefined','principal', 'reward') NOT NULL,
    `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY `idx_nonce` (`nonce`),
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

-- Table: t_scanned_imua_blocks
-- Purpose: Tracks the last scanned IMUA block to resume scanning from the correct point
DROP TABLE IF EXISTS `t_scanned_imua_blocks`;
CREATE TABLE `t_scanned_imua_blocks` (
    `id` INT AUTO_INCREMENT PRIMARY KEY,
    `block_number` BIGINT NOT NULL,
    `updated_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: bitcoin_mfa_attempts
-- Purpose: Stores MFA attempt information for CubeSigner Bitcoin transactions
DROP TABLE IF EXISTS `bitcoin_mfa_attempts`;
CREATE TABLE `bitcoin_mfa_attempts` (
    `id` INT AUTO_INCREMENT PRIMARY KEY,
    `nonce` BIGINT UNSIGNED NOT NULL,
    `mfa_id` VARCHAR(255) NOT NULL UNIQUE,
    `status` ENUM(
        'pending',
        'approved',
        'rejected',
        'expired',
        'broadcast_failed',
        'broadcast_success'
    ) NOT NULL DEFAULT 'pending',
    `expires_at` TIMESTAMP NOT NULL,
    `psbtHex` TEXT DEFAULT NULL COMMENT 'PSBT hex string from psbt.toHex()',
    `transaction_data` TEXT DEFAULT NULL COMMENT 'Serialized transaction data for MFA consistency',
    `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    `updated_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    -- Indexes for better query performance
    INDEX `idx_btc_mfa_attempts_nonce_status` (`nonce`, `status`),
    INDEX `idx_btc_mfa_attempts_mfa_id` (`mfa_id`),
    INDEX `idx_btc_mfa_attempts_status` (`status`),
    INDEX `idx_btc_mfa_attempts_expires_at` (`expires_at`),
    -- Foreign key to t_withdraw_btc_txs table
    CONSTRAINT `fk_btc_mfa_attempts_nonce` FOREIGN KEY (`nonce`) REFERENCES `t_withdraw_btc_txs`(`nonce`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Re-enable foreign key checks
SET FOREIGN_KEY_CHECKS = 1;
