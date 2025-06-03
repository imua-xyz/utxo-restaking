# utxo-restaking
This repository is a cross-chain bridge application, primarily focusing on
connecting Bitcoin/Doge and utxo alike chains with Imua blockchain.

## Repository Structure

```plaintext
src/
├── abi/
│   └── utxogateway.json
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
│   ├── monitor.imua.ts
│   └── signature.imua.ts
├── test/
├── types/
├── utils/
└── index.ts
```

## Key Components

1. **ABI**:
   The `abi` directory contains the interface definition for the `ImuaUTXOGateway` smart contract, which is crucial for interacting with the blockchain.

2. **Config**:
   Configuration management is centralized in the `config` directory, enhancing maintainability and ease of updates.

3. **Cubist**:
   The `cubist` directory suggests the use of a specialized framework for handling cross-chain operations, a key feature of this bridge.

4. **Network**:
   Network interactions are abstracted in the `network` directory, providing a unified interface for different blockchain communications.

5. **Service**:
   The core business logic resides in the `service` directory, with separate files for monitoring BTC and Imua networks, handling cross-chain transactions, and managing signatures.
6. **TypeScript**:
   TypeScript is used throughout the project, indicating a focus on type safety and developer experience.

---

## Startup Guide
This project supports two startup methods: **Regular Startup** and **Docker Startup**. Choose the appropriate method based on your needs.
### Regular Startup
The regular startup method is suitable for local development environments or non-containerized deployments. For detailed steps, refer to: [Regular Startup Documentation](./docs/utxo_regular_start.md).
### Docker Startup
The Docker startup method is suitable for containerized deployments, ensuring environment consistency. For detailed steps, refer to: [Docker Startup Documentation](./docs/utxo_docker_start.md).
**Note**: Choose the appropriate startup method based on your actual needs and refer to the corresponding documentation for operations.
