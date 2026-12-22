# Nora

A coding assistant that lives in the VS Code sidebar and uses any OpenRouter model.

In Agent mode it reads and edits files, searches the project, runs terminal commands and checks VS Code's diagnostics. In Ask mode it only answers. Read-only steps can run without asking, and you can block terminal commands you never want it to run.

## Build it

```sh
npm install
npm run compile
```

Press `F5` in VS Code to open a window with Nora loaded, run `Nora: Set OpenRouter API Key`, then open Nora from the activity bar.

## Settings

| Setting | Default |
|---|---|
| `nexusAI.model` | `xiaomi/mimo-v2-flash:free` |
| `nexusAI.mode` | `agent` |
| `nexusAI.autoApproveReadOnly` | `true` |
| `nexusAI.forbiddenCommands` | see `package.json` |

MIT licence.
