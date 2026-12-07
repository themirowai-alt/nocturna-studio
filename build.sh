#!/usr/bin/env bash
# Compila el motor de audio (solo necesita g++ con C++17).
set -e
cd "$(dirname "$0")"
mkdir -p bin
g++ -std=c++17 -O2 -Wall -Wextra -o bin/nocturna-engine engine/src/main.cpp
echo "Motor compilado en bin/nocturna-engine"
