#!/usr/bin/env bash
cd "$(dirname "$0")"
[ -x bin/nocturna-engine ] || ./build.sh
node app/server.js
