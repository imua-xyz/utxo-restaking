# MFA (Multi-Factor Authentication) Setup Guide

This guide explains how to configure and use MFA signing with CubeSigner in the UTXO Restaking application.

## Overview

The application supports MFA (Multi-Factor Authentication) for Bitcoin transaction signing through CubeSigner. **MFA behavior is automatically determined by CubeSigner's policy settings** - the application will automatically handle MFA workflows when CubeSigner requires approval for signing operations.

### Key Features
- **Automatic MFA Detection**: System automatically detects when CubeSigner requires MFA
- **Recovery Mechanism**: Built-in recovery for system crashes during MFA approval
- **Nonce-based Tracking**: MFA attempts are tracked by transaction nonce for consistency
- **Database Persistence**: MFA state is stored in database for recovery across restarts
- **Phase-based Processing**: Two-phase MFA flow (request → approval → completion)
- **Hardware-backed Security**: All signing operations occur within secure hardware enclaves
- **Tamper-proof Policies**: Programmable policies enforce transaction approval requirements
- **Anti-slashing Protection**: Built-in safeguards prevent double-signing attacks

### CubeSigner MFA Architecture

CubeSigner provides hardware-backed key management with programmable MFA policies:

```
┌─────────────────┐    ┌──────────────────┐    ┌─────────────────┐
│   Application   │───▶│  CubeSigner SDK  │───▶│   Secure HSM    │
│                 │    │   MFA Client     │    │   Hardware      │
└─────────────────┘    └──────────────────┘    └─────────────────┘
         │                        │                        │
         ▼                        ▼                        ▼
┌─────────────────┐    ┌──────────────────┐    ┌─────────────────┐
│ Policy Engine   │    │   MFA Request    │    │   Key Signing   │
│ (Approval Req)  │    │   Generation     │    │   Operations    │
└─────────────────┘    └──────────────────┘    └─────────────────┘
```

#### Security Benefits
- **Hardware Security Modules (HSM)**: All cryptographic operations occur in tamper-resistant hardware
- **Policy-based Access Control**: Fine-grained control over who can approve what transactions
- **Audit Trail**: Complete logging of all MFA requests and approvals
- **Anti-tampering**: Hardware-backed verification prevents unauthorized modifications
- **Zero-trust Architecture**: Every request is validated against current policies

## Configuration

### Environment Variables

Add the following environment variables to your `.env` file:

```bash
# MFA approval polling interval in milliseconds (default: 10000ms = 10 seconds)
CUBE_SIGNER_MFA_POLLING_INTERVAL=10000

# MFA approval timeout in milliseconds (default: 900000ms = 15 minutes)
CUBE_SIGNER_MFA_TIMEOUT=900000

# Your CubeSigner token (required)
CUBE_SIGNER_TOKEN=your_cubesigner_token_here

# Optional: AWS Lambda rotation settings
USE_AWS_LAMBDA_ROTATION=false
CUBE_SIGNER_SECRET_ARN=arn:aws:secretsmanager:region:account:secret:name
```

**Note**: There is no `CUBE_SIGNER_ENABLE_MFA` setting because MFA is controlled by CubeSigner's policy configuration, not by application settings.

### CubeSigner MFA Configuration

CubeSigner MFA is configured through programmable policies that define when MFA approval is required. The policies are written in a domain-specific language that allows fine-grained control over transaction approvals.

#### Basic MFA Policy Setup

```bash
# Create a role with MFA policy for high-value transactions
cs role create --name "mfa-signing-role" --policy '{
  "rules": [
    {
      "condition": "amount > 1000000",  // Require MFA for transactions > 1M satoshis
      "action": "require_mfa"
    }
  ]
}'

# Add your Bitcoin signing key to the MFA role
cs key add-role --key-id <YOUR_BITCOIN_KEY_ID> --role-id <MFA_ROLE_ID>
```

#### Advanced Policy Examples

```bash
# Policy with time-based and amount-based MFA requirements
cs role create --name "advanced-mfa-role" --policy '{
  "rules": [
    {
      "condition": "amount > 5000000",  // Large amounts always require MFA
      "action": "require_mfa"
    },
    {
      "condition": "time.hour >= 18 && time.hour <= 6",  // After hours
      "action": "require_mfa"
    },
    {
      "condition": "destination in [\"untrusted_address_1\", \"untrusted_address_2\"]",
      "action": "require_mfa"
    }
  ]
}'

# Policy for different MFA approval levels
cs role create --name "tiered-mfa-role" --policy '{
  "rules": [
    {
      "condition": "amount > 10000000",  // Very large amounts
      "action": "require_mfa",
      "mfa_config": {
        "approvers": ["admin1", "admin2"],  // Require multiple approvers
        "timeout": 3600  // 1 hour timeout
      }
    },
    {
      "condition": "amount > 1000000",  // Medium amounts
      "action": "require_mfa",
      "mfa_config": {
        "approvers": ["any"],  // Any authorized approver
        "timeout": 1800  // 30 minutes timeout
      }
    }
  ]
}'
```

#### Policy Deployment

```bash
# Deploy policy to production environment
cs role deploy --role-id <MFA_ROLE_ID> --environment production

# Test policy in staging environment first
cs role deploy --role-id <MFA_ROLE_ID> --environment staging
```

#### MFA Approval Workflow

1. **Policy Evaluation**: When a transaction is submitted, CubeSigner evaluates it against the configured policies
2. **MFA Request Generation**: If MFA is required, a unique MFA request ID is generated
3. **Approval Notification**: Authorized approvers receive notifications through configured channels
4. **Approval Submission**: Approvers review and approve/reject the request
5. **Transaction Completion**: Upon approval, the original transaction proceeds with signing

## How It Works

### 1. Normal Operation (No MFA Required)

When CubeSigner policy doesn't require MFA:

- Signing operations proceed immediately
- No manual approval required
- Transactions are broadcast automatically

### 2. MFA Operation (MFA Required by CubeSigner Policy)

When CubeSigner policy requires MFA, the withdrawal flow follows a secure, hardware-backed process:

#### Phase 1: Policy Evaluation & MFA Request
1. **Cross-chain service** processes withdrawal request from IMUA to BTC
2. **Transaction builder** creates PSBT and submits to CubeSigner for signing
3. **CubeSigner HSM** evaluates the transaction against configured policies
4. **Policy Engine** determines MFA is required based on transaction characteristics
5. **MFA Request Generation**: CubeSigner generates a unique MFA request ID
6. **Hardware-backed Storage**: Request details are securely stored in HSM
7. **MFA Manager** persists MFA attempt in `bitcoin_mfa_attempts` table with:
   - `nonce`: Transaction identifier for correlation
   - `mfa_id`: CubeSigner MFA request ID (hardware-generated)
   - `psbtHex`: Serialized PSBT for recovery
   - `expires_at`: MFA request expiration time (policy-configured)
   - `status`: 'pending'

#### Phase 2: MFA Approval & Hardware Signing
8. **MFA Manager** enters polling mode to monitor approval status
9. **Authorized Approvers** receive notification through CubeSigner interface
10. **Approval Review**: Approvers evaluate transaction details against policy requirements
11. **Hardware Verification**: CubeSigner HSM verifies approval authenticity
12. **Secure Signing**: Upon approval, HSM completes the signing operation
13. **Receipt Generation**: Hardware generates tamper-proof approval receipt
14. **Transaction Completion**: Signed transaction is returned to application
15. **Broadcast**: Transaction is broadcast to Bitcoin network
16. **Database Update**: Status updated to 'broadcast_success'

#### Recovery & Resilience Mechanisms
- **Crash Recovery**: `findActiveMfaAttempt()` detects pending MFA on restart
- **State Restoration**: `resumeMfaFlow()` continues interrupted MFA workflows
- **PSBT Recovery**: Serialized PSBT restored from database for continuation
- **Hardware Validation**: All recovered operations validated by HSM
- **Audit Trail**: Complete history maintained for compliance

#### Security Guarantees
- **Hardware-backed**: All cryptographic operations in tamper-resistant HSM
- **Policy Enforcement**: MFA requirements enforced at hardware level
- **Anti-tampering**: Hardware prevents unauthorized modifications
- **Auditability**: Complete transaction history with cryptographic proofs
- **Zero-trust**: Every operation validated against current policies

### 3. Withdrawal Flow with MFA Integration

The complete withdrawal flow integrates MFA seamlessly:

```
┌─────────────────────┐    ┌─────────────────────┐    ┌─────────────────────┐
│ IMUA Withdrawal     │───▶│ Cross-Chain Service │───▶│ Process PegOut      │
│ Event Detected      │    │ processWithdraw...  │    │ Request (Contract)  │
└─────────────────────┘    └─────────────────────┘    └─────────────────────┘
                                       │                         │
                                       ▼                         ▼
┌─────────────────────┐    ┌─────────────────────┐    ┌─────────────────────┐
│ execBtcPrincipal/   │◀───│ sendBtcTransaction  │───▶│ BitcoinTransaction  │
│ RewardTransaction   │    │ (route by address)  │    │ Builder.build...    │
└─────────────────────┘    └─────────────────────┘    └─────────────────────┘
           │                                                      │
           ▼                                                      ▼
┌─────────────────────┐    ┌─────────────────────┐    ┌─────────────────────┐
│ Check for Active    │───▶│ MFA Required?       │───▶│ Store MFA Attempt   │
│ MFA (nonce-based)   │    │ signPsbtWithMfa()   │    │ in Database         │
└─────────────────────┘    └─────────────────────┘    └─────────────────────┘
           │                         │                          │
           │ (Recovery)              │ (No MFA)                 ▼
           ▼                         ▼                ┌─────────────────────┐
┌─────────────────────┐    ┌─────────────────────┐    │ Poll for MFA        │
│ resumeMfaFlow()     │    │ Direct Broadcast    │    │ Approval (15min)    │
│ (from saved PSBT)   │    │                     │    │                     │
└─────────────────────┘    └─────────────────────┘    └─────────────────────┘
           │                         │                          │
           └─────────────────────────┼─────────────────────────┘
                                     ▼
                           ┌─────────────────────┐
                           │ Broadcast to BTC    │
                           │ Update Status       │
                           └─────────────────────┘
```

## Usage Examples

### Hardware-backed Bitcoin Transaction Signing

```typescript
import { execBtcPrincipalTransaction, execBtcRewardTransaction } from "./src/cubist/transaction";
import { CrossChainTx, ClientChain } from "./src/types/crossChainTxTypes";

// Principal withdrawal transaction (from vault)
// All signing operations occur within CubeSigner HSM
const principalTx: CrossChainTx = {
  nonce: 12345n,
  fromChain: ClientChain.IMUA,
  toChain: ClientChain.BTC,
  fromAddress: "bc1q...vault...", // VAULT_ADDRESS
  toAddress: "bc1q...user...",
  amount: 50000, // satoshis (0.0005 BTC)
  // ... other fields
};

// Transaction automatically evaluates CubeSigner policies
// MFA will be required if policy conditions are met (e.g., amount > threshold)
const principalTxId = await execBtcPrincipalTransaction(principalTx);
console.log("Principal withdrawal completed:", principalTxId);

// Reward withdrawal transaction (from reward vault)
const rewardTx: CrossChainTx = {
  nonce: 12346n,
  fromChain: ClientChain.IMUA,
  toChain: ClientChain.BTC,
  fromAddress: "bc1q...reward_vault...", // REWARD_VAULT_ADDRESS
  toAddress: "bc1q...user...",
  amount: 25000, // satoshis (0.00025 BTC)
  // ... other fields
};

const rewardTxId = await execBtcRewardTransaction(rewardTx);
console.log("Reward withdrawal completed:", rewardTxId);
```

### Direct MFA Manager Usage

```typescript
import { MfaManager } from "./src/cubist/mfaManager";
import { createCubeSignerClient } from "./src/cubist/csClient";

// Initialize with hardware-backed client
const client = await createCubeSignerClient();
const mfaManager = new MfaManager(client);

// Check client health and hardware status
const health = await mfaManager.getClientHealth();
console.log(`CubeSigner health: ${health.status} (${health.sessionType})`);

// List pending MFA requests
const pendingRequests = await mfaManager.listPendingMfaRequests();
console.log(`Pending MFA requests: ${pendingRequests.length}`);

// Get signing key (hardware-backed)
const signingKey = await mfaManager.getSigningKey("bc1q...your_address...");
```

### Policy-driven MFA Example

```typescript
// Example of how CubeSigner policies automatically trigger MFA
// This happens transparently within the HSM - no application changes needed

// Policy: Require MFA for transactions > 0.001 BTC
// When amount > 100000 satoshis, CubeSigner automatically:
// 1. Evaluates policy conditions in hardware
// 2. Generates MFA request if conditions met
// 3. Blocks signing until approval received
// 4. Completes signing with hardware-backed approval

const largeTransaction = {
  nonce: 12347n,
  amount: 200000, // 0.002 BTC - exceeds policy threshold
  // ... other fields
};

// Application code remains the same - MFA is handled transparently
const txId = await execBtcPrincipalTransaction(largeTransaction);
```

### Imua Transaction with MFA

```typescript
import { SignatureImuaSrv } from "./src/service/signature.imua";

const signatureService = new SignatureImuaSrv(false); // Use CubeSigner
const txObject = {
  to: "0x...",
  value: ethers.parseEther("0.1"),
  // ... other transaction fields
};

// The signing will automatically handle MFA if enabled
const signedTx = await signatureService.signTransaction(txObject);
```

## Monitoring and Logging

When MFA is required by CubeSigner policy, the application provides detailed logging:

```
INFO: CubeSigner connectivity validated and MFA manager initialized for address: bc1q...
INFO: No active MFA found for nonce 12345, proceeding with new transaction
INFO: MFA required: mfa_123456789
INFO: Created MFA attempt for nonce 12345, MFA ID: mfa_123456789, expires: 2024-01-01T12:15:00Z
INFO: Waiting for MFA approval: mfa_123456789
INFO: MFA approved: mfa_123456789
INFO: PSBT signing completed: mfa_123456789
INFO: broadcast btc transaction successful. txid: abc123def456...
INFO: New transaction successful with txid: abc123def456...

# For recovery scenarios:
INFO: Found active MFA for nonce 12345, resuming MFA flow
INFO: MFA completion successful - broadcast BTC transaction with txid: abc123def456...
```

## Troubleshooting

### Common Issues

1. **MFA Timeout**

   - Increase `CUBE_SIGNER_MFA_TIMEOUT` value
   - Ensure you approve the request within the timeout period

2. **MFA Not Required When Expected**

   - Check that your CubeSigner role has MFA policy configured
   - Verify your signing key is assigned to a role with MFA requirements
   - Use CubeSigner CLI to check role policies: `cs role show --role-id <ROLE_ID>`

3. **Approval Not Detected**
   - Check network connectivity to CubeSigner
   - Verify your CubeSigner token has correct permissions

### Debug Mode

Enable debug logging to see detailed MFA polling information:

```bash
# Set log level to debug
LOG_LEVEL=debug
```

## Security Considerations

### Hardware-backed Security Best Practices

1. **HSM Validation**: Always verify that cryptographic operations occur within CubeSigner HSM
2. **Policy Review**: Regularly audit and update MFA policies based on threat landscape
3. **Key Management**: Use separate keys for different environments (dev/staging/prod)
4. **Access Control**: Implement role-based access control for MFA approvers
5. **Audit Logging**: Enable comprehensive audit logging for all MFA operations

### MFA Policy Design

```json
{
  "best_practices": {
    "amount_thresholds": {
      "small": "100000",    // 0.001 BTC
      "medium": "1000000",  // 0.01 BTC
      "large": "10000000"   // 0.1 BTC
    },
    "time_based": {
      "business_hours": "09:00-18:00",
      "after_hours_mfa": true
    },
    "destination_whitelist": [
      "trusted_exchange_address_1",
      "trusted_wallet_address_2"
    ]
  }
}
```

### Hardware Security Features

- **Tamper-resistant**: HSM prevents physical and logical attacks
- **Secure Boot**: Hardware validates software integrity on startup
- **Key Isolation**: Private keys never leave the HSM
- **Audit Trail**: Cryptographic proof of all operations
- **Anti-replay**: Protection against replay attacks

### Operational Security

1. **Monitoring**: Implement real-time monitoring of MFA approval workflows
2. **Incident Response**: Have procedures for MFA approval delays or failures
3. **Backup Approvers**: Maintain multiple authorized approvers to prevent single points of failure
4. **Regular Drills**: Conduct regular MFA approval process testing
5. **Compliance**: Ensure MFA policies meet regulatory requirements

## Testing MFA

To test MFA functionality:

1. Configure a CubeSigner role with MFA requirements using the CLI
2. Assign your signing key to the MFA-enabled role
3. Initiate a transaction through the application
4. Monitor logs for MFA approval requests
5. Approve the request through CubeSigner interface
6. Verify transaction completion

Example test transaction:

```bash
# Run a service that triggers signing
npm run start-bridge

# In another terminal, trigger a test transaction
# The system will automatically detect if MFA is required based on CubeSigner policy
```

### Implementation Details

The MFA detection and handling is implemented across several key components:

#### Core MFA Components
- **`src/cubist/mfaManager.ts`** - `MfaManager` class for MFA lifecycle management
  - `signPsbtWithMfa()` - Two-phase PSBT signing with MFA support
  - `waitForMfaApproval()` - Polling mechanism with configurable timeout
  - `findActiveMfaAttempt()` - Database query for recovery
  - `createMfaAttempt()` - Stores MFA state for crash recovery

#### Transaction Flow Integration
- **`src/cubist/transaction.ts`** - Bitcoin transaction building with MFA
  - `BitcoinTransactionBuilder.buildTransaction()` - Main entry point
  - `initializeCubeSignerWithMfa()` - Client and MFA manager setup
  - `resumeMfaFlow()` - Recovery mechanism for interrupted MFA
  - `execBtcPrincipalTransaction()` / `execBtcRewardTransaction()` - Public APIs

#### Cross-Chain Service Integration
- **`src/service/crosschain.tx.ts`** - Withdrawal processing orchestration
  - `processWithdrawTransactionWithRetries()` - Retry logic with MFA support
  - `sendBtcTransaction()` - Routes to appropriate transaction type
  - `executeBtcTransaction()` - Determines principal vs reward transaction

#### Database Schema
- **`bitcoin_mfa_attempts` table** - MFA state persistence
  - `nonce` - Transaction identifier (BigInt)
  - `mfa_id` - CubeSigner MFA request ID
  - `status` - MFA status (pending/approved/rejected/expired/broadcast_success/broadcast_failed)
  - `psbtHex` - Serialized PSBT for recovery
  - `expires_at` - MFA request expiration timestamp
  - `transaction_data` - Additional transaction metadata

#### Status Management
- **`src/utils/statusManager.ts`** - Centralized status tracking
  - `CrossChainStatusManager.updateWithdrawStatus()` - Phase-based status updates
  - `WithdrawPhase.MFA_PROCESSING` - Dedicated MFA phase tracking

The system provides comprehensive MFA handling without requiring application-level configuration - MFA behavior is entirely determined by CubeSigner policy settings.
