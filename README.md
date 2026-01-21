# Nora (Nexus AI)

Nora is an advanced AI coding assistant for VS Code, designed to combine the best techniques from industry-leading tools like Cursor and Claude Code. It acts as a powerful pair programmer that can help you write, debug, and refactor code directly within your editor.

## Features

- **Dual Modes**:
  - **Agent Mode**: A fully autonomous mode where Nora can execute tools, run terminal commands, and modify files to complete complex tasks.
  - **Ask Mode**: A passive mode for getting answers and code suggestions without automatic execution.

- **Model Flexibility**: Choose from top-tier OpenRouter models including:
  - Xiaomi Mimo v2 Flash (Free)
  - Anthropic Claude 3.5 Sonnet
  - OpenAI GPT-4o / GPT-4.1
  - Google Gemini 2.0 Flash

- **Tool Integration**:
  - **File System**: Read, write, and list files.
  - **Terminal**: Execute safe terminal commands (with user-configurable blocked commands).
  - **Browser**: Built-in simple browser for previewing web apps.
  - **Scaffolding**: Quickly create production-ready Next.js applications (TS, Tailwind, ESLint).

- **Safety & Control**:
  - **Auto-Approve Read-Only**: Option to automatically approve safe operations like reading files while requiring confirmation for write/execute actions.
  - **Forbidden Commands**: precise control over which terminal commands are blocked (e.g., `rm -rf /`).

## Getting Started

1.  **Install the Extension**: Install Nora from the VS Code Marketplace or via VSIX.
2.  **Set API Key**:
    - Open the command palette (`Cmd+Shift+P` / `Ctrl+Shift+P`).
    - Run **Nora: Set OpenRouter API Key**.
    - specific your OpenRouter API key (starts with `sk-or-v1-...`).
3.  **Start Chatting**: Open the Nora view in the Activity Bar to start conversing.

## Commands

- `Nora: Set OpenRouter API Key`: Configure your LLM provider credential.
- `Nora: Open In-Editor Browser`: Open a URL in a simplifed side-browser (useful for standard localhost previews).
- `Nora: Create Next.js (TS) App`: One-click scaffold for a modern Next.js stack.
- `Nora: Clear Chat History`: Reset the current conversation context.

## Configuration

You can customize Nora in VS Code Settings (`Cmd+,`):

| Setting | Description | Default |
| :--- | :--- | :--- |
| `nexusAI.model` | The OpenRouter model to use. | `xiaomi/mimo-v2-flash:free` |
| `nexusAI.mode` | Operational mode (`agent` or `ask`). | `agent` |
| `nexusAI.autoApproveReadOnly` | skip confirmation for file reads/searches. | `true` |
| `nexusAI.customSystemPrompt` | detailed custom instructions for the agent. | `""` |
| `nexusAI.forbiddenCommands` | Array of dangerous commands to block. | `["rm -rf /", ...]` |

## Requirements

- A valid [OpenRouter](https://openrouter.ai/) API Key.

## License

[MIT](LICENSE)
