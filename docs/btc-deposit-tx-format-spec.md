# Bitcoin Deposit Transaction Format Specification for Exocore Staking

## Overview
This specification defines the required transaction format for depositing BTC into the Exocore staking system. All deposit transactions, whether initial or subsequent, must strictly follow this format to be considered valid by the system.

## Transaction Structure Requirements

### Inputs
- Must have one or more inputs
- No inputs can be from the vault address
- First input's address is considered the depositor's Bitcoin address

### Outputs
Must include the following required outputs (in any order):

1. **Vault Output**
   - Recipient: Vault address
   - Amount: Must be >= minimum required amount
   - Exactly one vault output allowed

2. **OP_RETURN Output**
   - Must contain exactly 20 bytes representing an Exocore address
   - Format: `OP_RETURN <20-byte Exocore address>`
   - Scriptpubkey format: "6a14{20 bytes}"
     - `6a`: OP_RETURN
     - `14`: length (20 in decimal)
     - Following 20 bytes: Exocore address

3. **Change Output(s)** (Optional)
   - Any additional outputs are allowed for change
   - Can send change back to sender or any other address
   - No restrictions on number, amount, or position of change outputs

## Address Registration Rules

### First-time Deposits
- If the Bitcoin address has no registered Exocore address:
  - The OP_RETURN output establishes the Bitcoin → Exocore address mapping
  - This mapping is permanent and cannot be changed
  - The system will register this mapping before processing the deposit

### Subsequent Deposits
- If the Bitcoin address has a registered Exocore address:
  - OP_RETURN must contain the same Exocore address as initially registered
  - Any mismatch will cause the transaction to be rejected
  - The deposit will be credited to the registered Exocore address

### Address Change Policy
- Address mappings are permanent and immutable
- To use a different Exocore address:
  - Must use a new Bitcoin address
  - Must perform a new first-time deposit from that address

## Validation Process
The system validates deposit transactions by:
1. Confirming transaction has required confirmations
2. Verifying no inputs are from vault address
3. Checking for exactly one vault output with sufficient amount
4. Validating exactly one OP_RETURN output
5. Verifying OP_RETURN data length (40 hex characters = 20 bytes)
6. For registered addresses:
   - Querying UTXOGateway contract for registered Exocore address
   - Verifying OP_RETURN matches registered address
7. For unregistered addresses:
   - Verifying OP_RETURN contains valid Exocore address format
