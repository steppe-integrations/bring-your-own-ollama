# Allows the local-llm-bridge browser extension to talk to Ollama.
# Sets OLLAMA_ORIGINS=chrome-extension://* persistently in the user
# environment, then prompts the user to restart Ollama (it reads the env
# var at startup, so a restart is required for the change to take effect).

[Environment]::SetEnvironmentVariable('OLLAMA_ORIGINS', 'chrome-extension://*', 'User')
Write-Host "OLLAMA_ORIGINS set to 'chrome-extension://*' for the current user."
Write-Host ""
Write-Host "Now: quit Ollama from the system tray and restart it."
Write-Host "Verify with: [Environment]::GetEnvironmentVariable('OLLAMA_ORIGINS','User')"
