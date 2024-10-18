# utxo-restaking
This repository is a cross-chain bridge application, primarily focusing on 
connecting Bitcoin/Doge and utxo alike chains with Exocore blockchain.

Here's a brief introduction to its structure:
````artifact

src/
├── abi/
│   └── exocorebtcgateway.json
├── config/
│   └── config.ts
├── cubist/
│   ├── csClient.ts
│   └── transaction.ts
├── network/
│   └── network.ts
├── service/
│   ├── crosschain.tx.ts
│   ├── monitor.btc.ts
│   ├── monitor.exo.ts
│   └── signature.exo.ts
├── test/
├── types/
├── utils/
└── index.ts

Key components:
1. ABI: Defines interface for ExocoreBTCGateway smart contract.
2. Config: Centralizes project configuration.
3. Cubist: Handles cross-chain transactions and client interactions.
4. Network: Provides unified interface for blockchain network interactions.
5. Service: Implements core functionalities like transaction monitoring and signatures.
````

1. The `abi` directory contains the interface definition for the ExocoreBTCGateway smart contract, crucial for interacting with the blockchain.

2. Configuration management is centralized in the `config` directory, enhancing maintainability.

3. The `cubist` directory suggests the use of a specialized framework for handling cross-chain operations, which is a key feature of this bridge.

4. Network interactions are abstracted in the `network` directory, providing a unified interface for different blockchain communications.

5. The core business logic resides in the `service` directory, with separate files for monitoring Bitcoin and Exo networks, handling cross-chain transactions, and managing signatures.

6. TypeScript is used throughout, indicating a focus on type safety and developer experience.
