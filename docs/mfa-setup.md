# MFA (Multi-Factor Authentication) Setup Guide

This guide explains how to configure and use MFA signing with CubeSigner in the UTXO Restaking application.

## Overview

The application supports MFA (Multi-Factor Authentication) for signing operations through CubeSigner. **MFA behavior is automatically determined by CubeSigner's policy settings** - the application will automatically handle MFA workflows when CubeSigner requires approval for signing operations.

## Configuration

### Environment Variables

Add the following environment variables to your `.env` file:

```bash
# MFA approval polling interval in milliseconds (default: 5000ms = 5 seconds)
CUBE_SIGNER_MFA_POLLING_INTERVAL=5000

# MFA approval timeout in milliseconds (default: 300000ms = 5 minutes)
CUBE_SIGNER_MFA_TIMEOUT=300000

# Your CubeSigner token (required)
CUBE_SIGNER_TOKEN=your_cubesigner_token_here
```

**Note**: There is no `CUBE_SIGNER_ENABLE_MFA` setting because MFA is controlled by CubeSigner's policy configuration, not by application settings.

### CubeSigner Role Configuration

Before using MFA, you need to configure your CubeSigner role to require MFA approval. Use the CubeSigner CLI:

```bash
# Create a role with MFA policy
cs role create --name "mfa-role" --policy '{
  "rules": [
    {
      "condition": "true",
      "action": "require_mfa"
    }
  ]
}'

# Add your signing key to the MFA role
cs key add-role --key-id <YOUR_KEY_ID> --role-id <MFA_ROLE_ID>
```

## How It Works

### 1. Normal Operation (No MFA Required)
When CubeSigner policy doesn't require MFA:
- Signing operations proceed immediately
- No manual approval required
- Transactions are broadcast automatically

### 2. MFA Operation (MFA Required by CubeSigner Policy)
When CubeSigner policy requires MFA:
1. Application initiates a signing operation via `signPsbt(psbtSignRequest)`
2. CubeSigner returns a `CubeSignerResponse` with an MFA ID (status 202)
3. Application automatically detects MFA requirement via `response.mfaId()`
4. Application logs the MFA ID and enters polling mode
5. User approves the request through CubeSigner interface
6. Application polls for approval status using `MfaManager`
7. Once approved, the signing operation completes automatically
8. Transaction is broadcast to the blockchain

### 3. Approval Workflow

The application automatically handles the MFA approval workflow:

```
┌─────────────────┐    ┌─────────────────┐    ┌─────────────────┐
│   Sign Request  │───▶│  Check Response │───▶│  MFA Required?  │
│  signPsbt()     │    │  response.mfaId()│   │  (Yes/No)       │
└─────────────────┘    └─────────────────┘    └─────────────────┘
                                                       │
                                                       ▼
                       ┌─────────────────┐    ┌─────────────────┐
                       │   Direct        │    │  Poll for       │
                       │   Complete      │    │  MFA Approval   │
                       │   (No MFA)      │    │  (MfaManager)   │
                       └─────────────────┘    └─────────────────┘
                                                       │
                       ┌─────────────────┐    ┌─────────────────┐
                       │   Transaction   │◀───│    Approved     │
                       │   Broadcast     │    │   (Complete)    │
                       └─────────────────┘    └─────────────────┘
```

## Usage Examples

### Bitcoin Transaction with MFA

```typescript
import { execBtcPrincipalTransaction } from './src/cubist/transaction';

// The transaction will automatically handle MFA if enabled
const txId = await execBtcPrincipalTransaction({
  fromAddress: 'bc1q...',
  toAddress: 'bc1q...',
  amount: 50000, // satoshis
});

console.log('Transaction completed:', txId);
```

### Imua Transaction with MFA

```typescript
import { SignatureImuaSrv } from './src/service/signature.imua';

const signatureService = new SignatureImuaSrv(false); // Use CubeSigner
const txObject = {
  to: '0x...',
  value: ethers.parseEther('0.1'),
  // ... other transaction fields
};

// The signing will automatically handle MFA if enabled
const signedTx = await signatureService.signTransaction(txObject);
```

## Monitoring and Logging

When MFA is required by CubeSigner policy, the application provides detailed logging:

```
INFO: CubeSigner connectivity validated successfully for address: bc1q...
INFO: MFA support enabled - signing operations may require approval based on CubeSigner policy
INFO: PSBT signing requires MFA approval. MFA ID: mfa_123456789
INFO: Waiting for MFA approval for request: mfa_123456789 (timeout: 300000ms)
INFO: MFA request mfa_123456789 approved successfully
INFO: Signing operation completed after MFA approval
INFO: Transaction successful with txid: abc123...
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

1. **MFA Configuration**: Always configure MFA for production environments
2. **Timeout Settings**: Set appropriate timeout values for your security requirements
3. **Approval Process**: Ensure only authorized personnel can approve MFA requests
4. **Token Security**: Keep your CubeSigner tokens secure and rotate them regularly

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
npm run start-btc

# In another terminal, trigger a test transaction
# The system will automatically detect if MFA is required based on CubeSigner policy
```

### Implementation Details

The MFA detection and handling is implemented in:
- `src/utils/sigutil.ts` - `signPsbtWithEndpoint()` and `handleMfaIfRequired()`
- `src/cubist/mfaManager.ts` - `MfaManager` class for polling and approval handling
- `src/cubist/transaction.ts` - Integration with transaction building

The system automatically logs MFA requests and handles the approval workflow without requiring application-level MFA configuration.