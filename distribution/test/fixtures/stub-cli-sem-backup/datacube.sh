#!/bin/sh
# CLI double without backup and restore (a tree without DAT-35): gate.sh only searches for backup.sh and restore.sh next to this file.
echo "STUB $*" >> "${FAKE_DOCKER_LOG:?}"
exit 64
