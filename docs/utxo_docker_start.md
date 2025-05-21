# **Docker Service Documentation and Startup Commands**

Below is the detailed documentation and Docker service startup commands based on the `docker-compose.yml` file you provided. The structure follows your request: **Documentation** first, followed by **Startup Commands**, and then **Example Workflow**.

---

## **1. Documentation**

### **1.1 Service Overview**

- **`btc`**: Monitors BTC-related services.
- **`bridge`**: Cross-chain bridging service.
- **`imua`**: IMUA monitoring service.
- **`mysql_db`**: MySQL database service for storing monitoring data.

### **1.2 Configuration Files**

- **`docker-compose.yml`**: Defines service configurations, networks, and volumes.
- **`.env`**: Environment variables file containing sensitive information like database passwords.

### **1.3 Directory Structure**

```
.
├── docker-compose.yml
├── Dockerfile
├── data
│   ├── .env
│   ├── logs
│   ├── sql
│       ├── init
│       ├── mysql_data
├── src
│   ├── service
│       ├── monitor.btc.ts
│       ├── crosschain.tx.ts
│       ├── monitor.imua.ts
```

- **`data`**: Stores logs, database initialization scripts, and data.
  - **`.env`**: Environment variables file containing database connection details.
  - **`logs`**: Directory for storing service logs.
  - **`sql/init`**: Directory for database initialization scripts.
  - **`mysql_data`**: Directory for MySQL data persistence.

### **1.4 Health Checks**

- Each service is configured with a health check to ensure availability.
- For example, the `btc` service checks the `/health` endpoint via an HTTP request.

### **1.5 Network Configuration**

- All services are connected to a custom bridge network `app_network`, ensuring inter-service communication.

---

## **2. Docker Service Startup Commands**

### **2.1 Build and Start Services**

you can check and run the **build-docker-image.sh** script directly to build
the image if you do not want to run docker-compose command.

```bash
docker-compose up -d
```

- **`-d`**: Run services in detached mode (background).
- This command builds the images (if not already built) and starts all defined services.

### **2.2 Check Service Status**

```bash
docker-compose ps
```

- Displays the running status, port mappings, and other information for all services.

### **2.3 Stop Services**

```bash
docker-compose down
```

- Stops and removes all service containers, networks, and mounted volumes.

### **2.4 View Service Logs**

```bash
docker-compose logs -f <service_name>
```

- **`<service_name>`**: Replace with the specific service name (e.g., `btc`, `bridge`, `imua`, or `mysql_db`).
- **`-f`**: Follow log output in real-time.

### **2.5 Restart a Single Service**

```bash
docker-compose restart <service_name>
```

- Restarts the specified service, useful for configuration updates or troubleshooting.

---

## **3. Example Workflow**

### **3.1 Initial Startup**

1. Ensure the `.env` file is correctly configured and in **data** directory

```bash
  docker-compose config
```

2. Run the following command:
   ```bash
   docker-compose up -d
   ```
3. Check the service status:
   ```bash
   docker-compose ps
   ```

### **3.2 Update Configuration**

1. Modify the `docker-compose.yml` and `.env` file.
2. Restart the services:
   ```bash
   docker-compose up -d --build
   ```

### **3.3 Troubleshooting**

1. View logs:
   ```bash
   docker-compose logs -f btc
   ```
2. Restart the service:
   ```bash
   docker-compose restart btc
   ```

## Note

If you're working in an environment where both formats exist, remember:

- `docker compose` is the newer recommended approach
- `docker-compose` is still maintained for backward compatibility
- Commands and arguments are nearly identical between both versions, just with different syntax

---
