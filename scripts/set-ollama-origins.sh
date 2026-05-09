#!/usr/bin/env bash
# Allows the local-llm-bridge browser extension to talk to Ollama.
# Sets OLLAMA_ORIGINS=chrome-extension://* in your shell profile, then
# prompts you to restart Ollama (it reads the env var at startup).

set -euo pipefail

VALUE='chrome-extension://*'

# Detect shell rc file. Bash and zsh cover ~all desktop Linux/macOS users.
if [ -n "${ZSH_VERSION-}" ] || [[ "${SHELL-}" == *zsh ]]; then
  RC="$HOME/.zshrc"
else
  RC="$HOME/.bashrc"
fi

LINE="export OLLAMA_ORIGINS='$VALUE'"

if grep -q "OLLAMA_ORIGINS" "$RC" 2>/dev/null; then
  echo "OLLAMA_ORIGINS already set in $RC — leaving it alone."
  echo "Current line:"
  grep "OLLAMA_ORIGINS" "$RC"
else
  echo "$LINE" >> "$RC"
  echo "Appended to $RC: $LINE"
fi

echo
echo "Now: open a new terminal (or 'source $RC'), then restart Ollama."
echo "Verify with: echo \$OLLAMA_ORIGINS"
