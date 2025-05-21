# **Build & Start Guide for utxo-restaking**

This document provides step-by-step instructions for compiling, running, and managing the **utxo-restaking** project.

---

## **Prerequisites**

- Ensure **Node.js** (v16 or higher) and **npm** are installed.
- Install project dependencies:
  ```bash
  npm install
  ```

---

## **Compilation**

The project is written in TypeScript and must be compiled to JavaScript before execution.

1. **Build the project**:

   ```bash
   npm run build
   ```

   This compiles the TypeScript files into the `dist/` directory.

2. **Rebuild the project** (clean + install + build):
   ```bash
   npm run rebuild
   ```

---

## **Steps to Configure `.env`**

Before starting the **utxo-restaking** project, you need to configure the `.env` file. This file contains environment-specific settings required for the application to function correctly.

1. **Rename `.env.example` to `.env`**:

   - Navigate to the root directory of the project.
   - Rename the `.env.example` file to `.env`:
     ```bash
     mv .env.example .env
     ```

2. **Modify Configuration Options**:
   - Open the `.env` file in a text editor.
   - Update the following key configuration options as needed:

---

## **Running in Normal Mode**

You can start the application in normal mode using the following commands:

1. **Start BTC Monitor**:

   ```bash
   npm run start-btc
   ```

2. **Start Cross-Chain Bridge**:

   ```bash
   npm run start-bridge
   ```

3. **Start Imua Monitor**:
   ```bash
   npm run start-imua
   ```

---

## **PM2 Service Management**

PM2 is a process manager for Node.js applications. It ensures that your application runs continuously and can be managed easily.

1. **Install PM2**:

   ```bash
   npm install -g pm2
   ```

2. **Start Services with PM2**:

   ```bash
   pm2 start pm2.config.json
   ```

3. **Managing Services**:
   - **List running services**:
     ```bash
     pm2 list
     ```
   - **Stop a service**:
     ```bash
     pm2 stop <service_name> || <service_pid>
     ```
   - **Restart a service**:
     ```bash
     pm2 restart <service_name>  || <service_pid>
     ```
   - **Monitor logs**:
     ```bash
     pm2 logs <service_name>  || <service_pid>
     ```
   - **Stop all services**:
     ```bash
     pm2 stop all
     ```

---

## **Conclusion**

This guide provides comprehensive instructions for compiling, running, and managing the **utxo-restaking** project. Whether you choose to run the application in **normal mode** or use **PM2 for service management**, ensure that all dependencies are installed and the code is properly compiled before execution.

```

```
