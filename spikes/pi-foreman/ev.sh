#!/bin/bash
# Usage: ./ev.sh <home-name> '<event json>'. One wake in run/<home-name>, made on first use.
set -eu
export PATH="/Users/bpallam2/.nvm/versions/node/v24.20.0/bin:$PATH"
S=/Users/bpallam2/Desktop/SocialSystemsLab/software-factories.spike-s7-pi-foreman/spikes/pi-foreman
home=$("$S/home.sh" "$1")
node "$S/wake.ts" "$home" "$2" || echo "wake exit $?"
