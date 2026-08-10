#!/bin/sh
set -e

# Pull the requested model on boot (weights persist on the mounted EFS volume)
# then start the Ollama server. Point the app at this server with
# LLM_PROVIDER=ollama and LLM_API_URL=http://<ollama-host>:11434.
MODEL="${LLM_MODEL:-llama3.1}"
echo "Pulling Ollama model: $MODEL"
/bin/ollama pull "$MODEL" || echo "WARN: model pull failed (will retry on next boot)"
echo "Starting Ollama server on 0.0.0.0:11434"
exec /bin/ollama serve
