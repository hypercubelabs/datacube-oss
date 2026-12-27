#!/usr/bin/env bash
# The Node image already includes Bash. Avoid starting a second Node every 15 seconds under emulation.
set -eu
proxy_port=${1:-8080}
ingress_port=${2:-8081}
[[ $proxy_port =~ ^[0-9]+$ ]] || exit 1
exec 3<>"/dev/tcp/127.0.0.1/$proxy_port"
printf 'GET /healthz HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n' >&3
# Docker limits the entire execution to 3 s in the native profile and 15 s in the emulated.
IFS=' ' read -r -t 10 protocol status rest <&3
exec 3>&-
[[ $protocol == HTTP/1.1 && $status == 200 ]] || exit 1

# Git and notifications only expose the proxy. The main gateway also needs to accept connections
# in the input, without checking the gateway and creating a cycle of dependencies.
if [[ $ingress_port != --proxy-only ]]; then
  [[ $ingress_port =~ ^[0-9]+$ ]] || exit 1
  exec 4<>"/dev/tcp/127.0.0.1/$ingress_port"
  exec 4>&-
fi
