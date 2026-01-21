import * as vscode from 'vscode';
import { AgentViewProvider } from './webview/webview-provider';
import { OpenRouterClient } from './openrouter-client';

let openRouterClient: OpenRouterClient | undefined;

export function activate(context: vscode.ExtensionContext) {
    console.log('Nora extension is now active');

    // Initialize OpenRouter client
    initializeClient(context);

    // Register the webview provider for the sidebar
    const agentViewProvider = new AgentViewProvider(context, () => openRouterClient);
    context.subscriptions.push(
        vscode.window.registerWebviewViewProvider(
            'nexusAI.chat',
            agentViewProvider,
            { webviewOptions: { retainContextWhenHidden: true } }
        )
    );

    // Command: Set API Key
    context.subscriptions.push(
        vscode.commands.registerCommand('nexusAI.setApiKey', async () => {
            const apiKey = await vscode.window.showInputBox({
                prompt: 'Enter your OpenRouter API Key',
                password: true,
                placeHolder: 'sk-or-v1-...',
                ignoreFocusOut: true
            });

            if (apiKey) {
                await context.secrets.store('openrouter.apiKey', apiKey);
                await initializeClient(context);
                vscode.window.showInformationMessage('OpenRouter API key saved successfully!');
                agentViewProvider.notifyApiKeySet();
            }
        })
    );

    // Command: Open In-Editor Browser
    context.subscriptions.push(
        vscode.commands.registerCommand('nexusAI.openBrowser', async () => {
            const url = await vscode.window.showInputBox({
                prompt: 'Enter URL to open',
                placeHolder: 'http://localhost:3000',
                value: 'http://localhost:3000'
            });

            if (url) {
                await vscode.commands.executeCommand('simpleBrowser.api.open', url);
            }
        })
    );

    // Command: Create Next.js App
    context.subscriptions.push(
        vscode.commands.registerCommand('nexusAI.newNextApp', async () => {
            const folderUri = await vscode.window.showOpenDialog({
                canSelectFolders: true,
                canSelectFiles: false,
                canSelectMany: false,
                openLabel: 'Select folder for new Next.js app'
            });

            if (folderUri && folderUri[0]) {
                const appName = await vscode.window.showInputBox({
                    prompt: 'Enter app name',
                    placeHolder: 'my-next-app'
                });

                if (appName) {
                    const terminal = vscode.window.createTerminal('Nora - Next.js');
                    terminal.show();
                    terminal.sendText(`cd "${folderUri[0].fsPath}" && npx -y create-next-app@latest ${appName} --typescript --eslint --app --tailwind --src-dir --import-alias "@/*"`);
                }
            }
        })
    );

    // Command: Clear Chat
    context.subscriptions.push(
        vscode.commands.registerCommand('nexusAI.clearChat', () => {
            agentViewProvider.clearChat();
        })
    );
}

async function initializeClient(context: vscode.ExtensionContext): Promise<void> {
    const apiKey = await context.secrets.get('openrouter.apiKey');
    if (apiKey) {
        openRouterClient = new OpenRouterClient(apiKey);
    }
}

export function deactivate() {
    console.log('Nora extension deactivated');
}
