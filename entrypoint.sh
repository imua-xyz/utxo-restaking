cat << EOF > entrypoint.sh
#!/bin/bash

# Choose the service to run based on the SERVICE_NAME environment variable
case "\$SERVICE_NAME" in
  "btc")
    ts-node src/service/monitor.btc.ts
    ;;
  "bridge")
    ts-node src/service/crosschain.tx.ts
    ;;
  "exo")
    ts-node src/service/monitor.exo.ts
    ;;
  *)
    echo "Error: Unknown service name. Please set SERVICE_NAME to 'btc', 'bridge', or 'exo'."
    exit 1
    ;;
esac
EOF

chmod +x entrypoint.sh
