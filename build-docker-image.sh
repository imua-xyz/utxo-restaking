#!/bin/bash

# Set image name and tag
IMAGE_NAME="imua-utxo-restake"
TAG="18.19.1"

# Build Docker image
echo "Building Docker image..."
docker build -t ${IMAGE_NAME}:${TAG} .

# Check if the build was successful
if [ $? -eq 0 ]; then
    echo "Docker image built successfully: ${IMAGE_NAME}:${TAG}"
else
    echo "Error: Docker image build failed"
    exit 1
fi

# List the built image
echo "Listing built image:"
docker images | grep ${IMAGE_NAME}

echo "To run the services, use:"
echo "docker run -e SERVICE_NAME=btc ${IMAGE_NAME}:${TAG}"
echo "docker run -e SERVICE_NAME=bridge ${IMAGE_NAME}:${TAG}"
echo "docker run -e SERVICE_NAME=imua ${IMAGE_NAME}:${TAG}"
