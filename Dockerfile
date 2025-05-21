# Use Node.js 22.14.0 image as the base image
FROM node:22.14.0

# Set the working directory
WORKDIR /app

# Copy package.json and package-lock.json (if it exists)
COPY package*.json ./

# Install dependencies
RUN npm install

# Copy tsconfig.json
COPY tsconfig.json ./

# Copy source code
COPY src ./src

# Install ts-node globally
RUN npm install -g ts-node

# Copy the entrypoint script
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

# Set the entrypoint
ENTRYPOINT ["/bin/bash", "/entrypoint.sh"]
