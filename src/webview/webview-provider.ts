import * as vscode from 'vscode';
import { OpenRouterClient, ChatMessage } from '../openrouter-client';
import { getSystemPrompt } from '../prompts/system-prompt';
import { toolDefinitions, executeTool } from '../tools';

export class AgentViewProvider implements vscode.WebviewViewProvider {
    private _view?: vscode.WebviewView;
    private _context: vscode.ExtensionContext;
    private _getClient: () => OpenRouterClient | undefined;
    private _messages: ChatMessage[] = [];
    private _todos: Array<{ id: string; content: string; status: string }> = [];
    private _mode: 'ask' | 'agent' = 'agent';
    private _forbiddenCommands: string[] = ['rm -rf /', 'rm -rf ~', 'sudo rm -rf', ':(){:|:&};:', 'mkfs', 'dd if='];
    private _customPrompt: string = '';
    private _thinkMode: boolean = false;

    constructor(
        context: vscode.ExtensionContext,
        getClient: () => OpenRouterClient | undefined
    ) {
        this._context = context;
        this._getClient = getClient;
        this._loadSettings();
    }

    private async _loadSettings(): Promise<void> {
        const config = vscode.workspace.getConfiguration('nexusAI');
        this._mode = config.get('mode', 'agent') as 'ask' | 'agent';
        this._forbiddenCommands = config.get('forbiddenCommands', this._forbiddenCommands);
        this._customPrompt = config.get('customSystemPrompt', '');
    }

    public resolveWebviewView(
        webviewView: vscode.WebviewView,
        _context: vscode.WebviewViewResolveContext,
        _token: vscode.CancellationToken
    ): void {
        this._view = webviewView;

        webviewView.webview.options = {
            enableScripts: true,
            localResourceRoots: [this._context.extensionUri]
        };

        webviewView.webview.html = this._getHtmlContent();

        webviewView.webview.onDidReceiveMessage(async (message) => {
            switch (message.type) {
                case 'prompt':
                    this._thinkMode = message.thinkMode || false;
                    await this.handleUserMessage(message.text, message.attachments);
                    break;
                case 'setMode':
                    this._mode = message.mode;
                    await vscode.workspace.getConfiguration('nexusAI').update('mode', message.mode, true);
                    break;
                case 'setThinkMode':
                    this._thinkMode = message.enabled;
                    break;
                case 'newConversation':
                    this.clearChat();
                    break;
                case 'openSettings':
                    await vscode.commands.executeCommand('workbench.action.openSettings', 'nexusAI');
                    break;
                case 'setApiKey':
                    await vscode.commands.executeCommand('nexusAI.setApiKey');
                    break;
                case 'saveForbiddenCommands':
                    this._forbiddenCommands = message.commands;
                    await vscode.workspace.getConfiguration('nexusAI').update('forbiddenCommands', message.commands, true);
                    break;
                case 'saveCustomPrompt':
                    this._customPrompt = message.prompt;
                    await vscode.workspace.getConfiguration('nexusAI').update('customSystemPrompt', message.prompt, true);
                    break;
                case 'ready':
                    this.sendToWebview({
                        type: 'init',
                        hasApiKey: !!this._getClient(),
                        mode: this._mode,
                        thinkMode: this._thinkMode,
                        forbiddenCommands: this._forbiddenCommands,
                        customPrompt: this._customPrompt,
                        tools: toolDefinitions.map(t => ({ name: t.function.name, description: t.function.description }))
                    });
                    break;
            }
        });
    }

    public notifyApiKeySet(): void {
        this.sendToWebview({ type: 'apiKeySet' });
    }

    public clearChat(): void {
        this._messages = [];
        this._todos = [];
        this.sendToWebview({ type: 'clearChat' });
    }

    private isForbiddenCommand(command: string): boolean {
        return this._forbiddenCommands.some(forbidden =>
            command.toLowerCase().includes(forbidden.toLowerCase())
        );
    }

    private async handleUserMessage(text: string, attachments?: any[]): Promise<void> {
        const client = this._getClient();
        if (!client) {
            this.sendToWebview({
                type: 'error',
                message: 'Please set your OpenRouter API key first'
            });
            return;
        }

        this._messages.push({ role: 'user', content: text });
        this.sendToWebview({ type: 'userMessage', content: text, files: attachments });

        const systemMessage = await this.buildSystemMessage();
        const messagesWithSystem: ChatMessage[] = [
            { role: 'system', content: systemMessage },
            ...this._messages
        ];

        try {
            let fullContent = '';
            let toolCalls: any[] = [];

            this.sendToWebview({ type: 'assistantStart' });

            for await (const chunk of client.streamChat(messagesWithSystem, toolDefinitions)) {
                const choice = chunk.choices?.[0];
                if (choice?.delta?.content) {
                    fullContent += choice.delta.content;
                    this.sendToWebview({ type: 'assistantChunk', content: choice.delta.content });
                }

                if (choice?.delta?.tool_calls) {
                    for (const tc of choice.delta.tool_calls) {
                        if (!toolCalls[tc.index]) {
                            toolCalls[tc.index] = { id: '', function: { name: '', arguments: '' } };
                        }
                        if (tc.id) toolCalls[tc.index].id = tc.id;
                        if (tc.function?.name) toolCalls[tc.index].function.name = tc.function.name;
                        if (tc.function?.arguments) toolCalls[tc.index].function.arguments += tc.function.arguments;
                    }
                }
            }

            this.sendToWebview({ type: 'assistantEnd' });

            if (fullContent || toolCalls.length > 0) {
                const assistantMessage: ChatMessage = {
                    role: 'assistant',
                    content: fullContent,
                    tool_calls: toolCalls.length > 0 ? toolCalls.map(tc => ({
                        id: tc.id,
                        type: 'function' as const,
                        function: tc.function
                    })) : undefined
                };
                this._messages.push(assistantMessage);
            }

            if (toolCalls.length > 0) {
                if (this._mode === 'ask') {
                    this.sendToWebview({
                        type: 'askModeToolSuggestion',
                        tools: toolCalls.map(tc => ({
                            name: tc.function.name,
                            args: JSON.parse(tc.function.arguments || '{}')
                        }))
                    });
                } else {
                    await this.executeToolCalls(toolCalls, client);
                }
            }

        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown error';
            this.sendToWebview({ type: 'error', message: errorMessage });
        }
    }

    private async executeToolCalls(toolCalls: any[], client: OpenRouterClient): Promise<void> {
        for (const tc of toolCalls) {
            const toolName = tc.function.name;
            let args: any;

            try {
                args = JSON.parse(tc.function.arguments);
            } catch {
                args = {};
            }

            // Check for forbidden commands
            if (toolName === 'run_terminal_cmd' && this.isForbiddenCommand(args.command || '')) {
                this.sendToWebview({
                    type: 'toolBlocked',
                    name: toolName,
                    reason: 'This command is in your forbidden commands list'
                });
                this._messages.push({
                    role: 'tool',
                    content: 'Command blocked: This command is forbidden by user settings.',
                    tool_call_id: tc.id,
                    name: toolName
                });
                continue;
            }

            this.sendToWebview({
                type: 'toolCall',
                name: toolName,
                args
            });

            try {
                const result = await executeTool(toolName, args);

                this._messages.push({
                    role: 'tool',
                    content: typeof result === 'string' ? result : JSON.stringify(result),
                    tool_call_id: tc.id,
                    name: toolName
                });

                this.sendToWebview({
                    type: 'toolResult',
                    name: toolName,
                    result: typeof result === 'string' ? result : JSON.stringify(result, null, 2)
                });
            } catch (error) {
                const errorMessage = error instanceof Error ? error.message : 'Tool execution failed';
                this._messages.push({
                    role: 'tool',
                    content: `Error: ${errorMessage}`,
                    tool_call_id: tc.id,
                    name: toolName
                });

                this.sendToWebview({
                    type: 'toolError',
                    name: toolName,
                    error: errorMessage
                });
            }
        }

        // Continue conversation after tool execution
        const systemMessage = await this.buildSystemMessage();
        const messagesWithSystem: ChatMessage[] = [
            { role: 'system', content: systemMessage },
            ...this._messages
        ];

        let fullContent = '';
        let newToolCalls: any[] = [];

        this.sendToWebview({ type: 'assistantStart' });

        for await (const chunk of client.streamChat(messagesWithSystem, toolDefinitions)) {
            const choice = chunk.choices?.[0];
            if (choice?.delta?.content) {
                fullContent += choice.delta.content;
                this.sendToWebview({ type: 'assistantChunk', content: choice.delta.content });
            }

            if (choice?.delta?.tool_calls) {
                for (const tc of choice.delta.tool_calls) {
                    if (!newToolCalls[tc.index]) {
                        newToolCalls[tc.index] = { id: '', function: { name: '', arguments: '' } };
                    }
                    if (tc.id) newToolCalls[tc.index].id = tc.id;
                    if (tc.function?.name) newToolCalls[tc.index].function.name = tc.function.name;
                    if (tc.function?.arguments) newToolCalls[tc.index].function.arguments += tc.function.arguments;
                }
            }
        }

        this.sendToWebview({ type: 'assistantEnd' });

        if (fullContent || newToolCalls.length > 0) {
            this._messages.push({
                role: 'assistant',
                content: fullContent,
                tool_calls: newToolCalls.length > 0 ? newToolCalls.map(tc => ({
                    id: tc.id,
                    type: 'function' as const,
                    function: tc.function
                })) : undefined
            });
        }

        if (newToolCalls.length > 0) {
            await this.executeToolCalls(newToolCalls, client);
        }
    }

    private async buildSystemMessage(): Promise<string> {
        const workspaceFolders = vscode.workspace.workspaceFolders;
        const cwd = workspaceFolders?.[0]?.uri.fsPath || process.cwd();
        const os = process.platform;

        const openEditors = vscode.window.visibleTextEditors;
        const openFiles = openEditors.map(e => e.document.uri.fsPath);

        const activeEditor = vscode.window.activeTextEditor;
        const selection = activeEditor?.selection;
        const selectedText = activeEditor?.document.getText(selection);

        let basePrompt = getSystemPrompt({
            cwd,
            os,
            openFiles,
            selectedText,
            todos: this._todos
        });

        // Add mode-specific instructions
        if (this._mode === 'ask') {
            basePrompt += '\n\nIMPORTANT: You are in ASK MODE. Do NOT execute any tools. Instead, explain what actions you WOULD take and provide code suggestions. Let the user decide whether to proceed.';
        }

        // Add custom prompt if set
        if (this._customPrompt) {
            basePrompt += '\n\nUser Custom Instructions:\n' + this._customPrompt;
        }

        return basePrompt;
    }

    private sendToWebview(message: any): void {
        this._view?.webview.postMessage(message);
    }

    private _getHtmlContent(): string {
        return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Nora</title>
    <style>
        :root {
            --bg-primary: #0a0a0a;
            --bg-secondary: #111111;
            --bg-tertiary: #1a1a1a;
            --bg-hover: rgba(255, 255, 255, 0.05);
            --border-color: rgba(255, 255, 255, 0.08);
            --text-primary: rgba(255, 255, 255, 0.95);
            --text-secondary: rgba(255, 255, 255, 0.6);
            --text-muted: rgba(255, 255, 255, 0.4);
            --accent: #6366f1;
            --accent-light: #818cf8;
            --accent-glow: rgba(99, 102, 241, 0.25);
            --success: #10b981;
            --error: #ef4444;
            --warning: #f59e0b;
        }
        
        * { box-sizing: border-box; margin: 0; padding: 0; }
        
        body {
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            font-size: 13px;
            color: var(--text-primary);
            background: var(--bg-primary);
            height: 100vh;
            display: flex;
            flex-direction: column;
            line-height: 1.5;
        }
        
        ::-webkit-scrollbar { width: 6px; }
        ::-webkit-scrollbar-track { background: transparent; }
        ::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.12); border-radius: 3px; }
        ::-webkit-scrollbar-thumb:hover { background: rgba(255,255,255,0.2); }
        
        .header {
            padding: 12px 14px;
            border-bottom: 1px solid var(--border-color);
            display: flex;
            align-items: center;
            justify-content: space-between;
            background: var(--bg-secondary);
            position: relative;
            z-index: 100;
        }
        
        .header-left { display: flex; align-items: center; gap: 10px; }
        
        .logo {
            width: 26px; height: 26px;
            border-radius: 7px;
            background: linear-gradient(135deg, #6366f1 0%, #8b5cf6 50%, #a855f7 100%);
            display: flex; align-items: center; justify-content: center;
            font-size: 13px;
            box-shadow: 0 2px 8px rgba(99, 102, 241, 0.35);
        }
        
        .header-title { font-size: 13px; font-weight: 600; }
        .header-right { display: flex; align-items: center; gap: 8px; }
        
        .new-chat-btn, .toolbar-btn {
            padding: 5px 10px;
            font-size: 11px;
            font-weight: 500;
            border: 1px solid var(--border-color);
            background: var(--bg-tertiary);
            color: var(--text-secondary);
            cursor: pointer;
            border-radius: 6px;
            transition: all 0.2s;
            display: flex;
            align-items: center;
            gap: 4px;
        }
        
        .new-chat-btn:hover, .toolbar-btn:hover {
            background: var(--bg-hover);
            color: var(--text-primary);
            border-color: var(--accent);
        }
        
        .toolbar-btn.active {
            background: var(--accent);
            color: white;
            border-color: var(--accent);
        }
        
        .mode-toggle {
            display: flex;
            background: var(--bg-tertiary);
            border-radius: 8px;
            padding: 3px;
            border: 1px solid var(--border-color);
        }
        
        .mode-btn {
            padding: 5px 10px;
            font-size: 11px;
            font-weight: 500;
            border: none;
            background: transparent;
            color: var(--text-muted);
            cursor: pointer;
            border-radius: 5px;
            transition: all 0.2s;
        }
        
        .mode-btn.active {
            background: var(--accent);
            color: white;
            box-shadow: 0 2px 6px var(--accent-glow);
        }
        
        .settings-btn {
            width: 28px; height: 28px;
            border-radius: 6px;
            border: 1px solid var(--border-color);
            background: var(--bg-tertiary);
            color: var(--text-muted);
            cursor: pointer;
            display: flex; align-items: center; justify-content: center;
            transition: all 0.2s;
        }
        
        .settings-btn:hover { color: var(--text-primary); background: var(--bg-hover); border-color: var(--accent); }
        
        .settings-panel {
            display: none;
            position: absolute;
            top: 100%;
            right: 0;
            width: 320px;
            max-height: 400px;
            overflow-y: auto;
            background: var(--bg-secondary);
            border: 1px solid var(--border-color);
            border-radius: 12px;
            box-shadow: 0 8px 32px rgba(0,0,0,0.5);
            z-index: 1000;
            padding: 16px;
        }
        
        .settings-panel.open { display: block; }
        .settings-section { margin-bottom: 16px; }
        .settings-section:last-child { margin-bottom: 0; }
        
        .settings-label {
            font-size: 11px;
            font-weight: 600;
            color: var(--text-muted);
            text-transform: uppercase;
            margin-bottom: 8px;
            display: block;
        }
        
        .settings-textarea {
            width: 100%;
            padding: 8px 10px;
            background: var(--bg-tertiary);
            border: 1px solid var(--border-color);
            border-radius: 6px;
            color: var(--text-primary);
            font-size: 12px;
            font-family: inherit;
            min-height: 60px;
            resize: vertical;
        }
        
        .settings-textarea:focus {
            outline: none;
            border-color: var(--accent);
        }
        
        .tools-list { display: flex; flex-wrap: wrap; gap: 6px; }
        
        .tool-badge {
            display: flex;
            align-items: center;
            gap: 4px;
            padding: 4px 8px;
            background: var(--bg-tertiary);
            border: 1px solid var(--border-color);
            border-radius: 6px;
            font-size: 10px;
            color: var(--text-secondary);
        }
        
        .chat-container {
            flex: 1;
            overflow-y: auto;
            padding: 16px;
            scroll-behavior: smooth;
        }
        
        .message { margin-bottom: 20px; animation: fadeIn 0.3s ease-out; }
        
        @keyframes fadeIn {
            from { opacity: 0; transform: translateY(8px); }
            to { opacity: 1; transform: translateY(0); }
        }
        
        .message-wrapper { display: flex; gap: 12px; align-items: flex-start; }
        .message.user .message-wrapper { flex-direction: row-reverse; }
        
        .avatar {
            width: 28px; height: 28px;
            border-radius: 8px;
            display: flex; align-items: center; justify-content: center;
            flex-shrink: 0;
            font-size: 12px;
        }
        
        .avatar.user { background: linear-gradient(135deg, #374151 0%, #1f2937 100%); }
        .avatar.assistant {
            background: linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%);
            box-shadow: 0 2px 8px rgba(99, 102, 241, 0.25);
        }
        
        .message-content { flex: 1; min-width: 0; }
        .message.user .message-content { display: flex; justify-content: flex-end; }
        
        .message-bubble {
            padding: 12px 14px;
            border-radius: 12px;
            max-width: 90%;
            white-space: pre-wrap;
            word-break: break-word;
        }
        
        .message.user .message-bubble {
            background: var(--bg-tertiary);
            border: 1px solid var(--border-color);
        }
        
        .message.assistant .message-bubble {
            background: transparent;
            padding-left: 0;
        }
        
        .working-container {
            display: none;
            align-items: center;
            gap: 8px;
            margin-bottom: 12px;
        }
        
        .working-container.visible { display: flex; }
        
        .working-text { font-size: 12px; color: var(--text-secondary); }
        
        .working-dots { display: flex; gap: 4px; }
        
        .working-dot {
            width: 4px; height: 4px;
            background: var(--text-muted);
            border-radius: 50%;
            animation: pulse 1.4s ease-in-out infinite;
        }
        
        .working-dot:nth-child(1) { animation-delay: 0s; }
        .working-dot:nth-child(2) { animation-delay: 0.2s; }
        .working-dot:nth-child(3) { animation-delay: 0.4s; }
        
        @keyframes pulse {
            0%, 80%, 100% { opacity: 0.3; transform: scale(1); }
            40% { opacity: 1; transform: scale(1.2); }
        }
        
        .reasoning-container { display: none; margin-bottom: 12px; }
        .reasoning-container.visible { display: block; }
        
        .reasoning-header {
            display: flex;
            align-items: center;
            gap: 8px;
            padding: 6px 0;
        }
        
        .reasoning-label {
            font-size: 12px;
            font-weight: 500;
            background: linear-gradient(90deg, #6b7280 0%, #fff 50%, #6b7280 100%);
            background-size: 200% auto;
            -webkit-background-clip: text;
            -webkit-text-fill-color: transparent;
            animation: shimmer 2.5s linear infinite;
        }
        
        .reasoning-label.done {
            background: none;
            -webkit-text-fill-color: var(--text-muted);
            animation: none;
        }
        
        @keyframes shimmer {
            0% { background-position: 200% center; }
            100% { background-position: -200% center; }
        }
        
        .reasoning-timer, .reasoning-tokens {
            font-size: 11px;
            color: var(--text-muted);
            font-family: monospace;
        }
        
        .reasoning-tokens {
            color: var(--accent-light);
            margin-left: auto;
            padding: 2px 6px;
            background: rgba(99, 102, 241, 0.15);
            border-radius: 4px;
        }
        
        .reasoning-content {
            margin-left: 4px;
            padding: 10px 14px;
            border-left: 2px solid rgba(255,255,255,0.1);
            background: rgba(255,255,255,0.02);
            border-radius: 0 8px 8px 0;
            max-height: 180px;
            overflow-y: auto;
        }
        
        .reasoning-text {
            font-size: 12px;
            color: var(--text-secondary);
            line-height: 1.6;
            white-space: pre-wrap;
        }
        
        .cursor {
            display: inline-block;
            width: 2px;
            height: 14px;
            background: var(--text-muted);
            animation: blink 1s step-end infinite;
        }
        
        @keyframes blink {
            0%, 100% { opacity: 1; }
            50% { opacity: 0; }
        }
        
        .tool-card {
            background: var(--bg-tertiary);
            border: 1px solid var(--border-color);
            border-radius: 10px;
            padding: 12px 14px;
            margin: 12px 0;
        }
        
        .tool-header {
            display: flex;
            align-items: center;
            justify-content: space-between;
        }
        
        .tool-name {
            font-size: 12px;
            font-weight: 600;
            color: var(--accent-light);
            display: flex;
            align-items: center;
            gap: 6px;
        }
        
        .tool-status {
            font-size: 10px;
            padding: 3px 8px;
            border-radius: 6px;
            font-weight: 500;
            text-transform: uppercase;
        }
        
        .tool-status.running { background: rgba(245, 158, 11, 0.15); color: var(--warning); }
        .tool-status.complete { background: rgba(16, 185, 129, 0.15); color: var(--success); }
        .tool-status.error, .tool-status.blocked { background: rgba(239, 68, 68, 0.15); color: var(--error); }
        
        .tool-result {
            margin-top: 8px;
            background: rgba(0,0,0,0.3);
            border-radius: 6px;
            padding: 10px;
            font-family: monospace;
            font-size: 11px;
            color: var(--text-secondary);
            max-height: 120px;
            overflow-y: auto;
            white-space: pre-wrap;
        }
        
        .error-card {
            background: rgba(239, 68, 68, 0.1);
            border: 1px solid rgba(239, 68, 68, 0.3);
            border-radius: 10px;
            padding: 12px 14px;
            margin: 12px 0;
            color: #fca5a5;
            font-size: 12px;
        }
        
        .welcome-screen {
            flex: 1;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            padding: 32px;
            text-align: center;
        }
        
        .welcome-logo {
            width: 56px; height: 56px;
            border-radius: 16px;
            background: linear-gradient(135deg, #6366f1 0%, #8b5cf6 50%, #a855f7 100%);
            display: flex; align-items: center; justify-content: center;
            font-size: 28px;
            margin-bottom: 20px;
            box-shadow: 0 4px 24px rgba(99, 102, 241, 0.4);
        }
        
        .welcome-title {
            font-size: 20px;
            font-weight: 600;
            margin-bottom: 8px;
        }
        
        .welcome-subtitle {
            font-size: 13px;
            color: var(--text-secondary);
            max-width: 280px;
            margin-bottom: 24px;
        }
        
        .api-key-btn {
            padding: 12px 24px;
            background: linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%);
            color: white;
            border: none;
            border-radius: 10px;
            font-size: 13px;
            font-weight: 500;
            cursor: pointer;
            transition: all 0.2s;
        }
        
        .api-key-btn:hover {
            transform: translateY(-1px);
            box-shadow: 0 4px 20px rgba(99, 102, 241, 0.4);
        }
        
        .input-container {
            padding: 14px;
            border-top: 1px solid var(--border-color);
            background: var(--bg-secondary);
            position: relative;
        }
        
        .attached-files {
            display: none;
            flex-wrap: wrap;
            gap: 8px;
            margin-bottom: 12px;
        }
        
        .attached-files.has-files { display: flex; }
        
        .attached-file {
            display: flex;
            align-items: center;
            gap: 8px;
            padding: 6px 10px;
            background: var(--bg-tertiary);
            border: 1px solid var(--border-color);
            border-radius: 8px;
        }
        
        .attached-file-name {
            font-size: 11px;
            color: var(--text-primary);
            max-width: 120px;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }
        
        .attached-file-remove {
            width: 16px; height: 16px;
            border-radius: 50%;
            border: none;
            background: rgba(255,255,255,0.1);
            color: var(--text-muted);
            cursor: pointer;
            font-size: 10px;
            display: flex;
            align-items: center;
            justify-content: center;
        }
        
        .attached-file-remove:hover {
            background: rgba(239, 68, 68, 0.3);
            color: var(--error);
        }
        
        .drop-overlay {
            display: none;
            position: absolute;
            inset: 0;
            background: rgba(99, 102, 241, 0.1);
            border: 2px dashed var(--accent);
            border-radius: 12px;
            align-items: center;
            justify-content: center;
            flex-direction: column;
            gap: 8px;
            z-index: 100;
        }
        
        .drop-overlay.visible { display: flex; }
        
        .input-wrapper {
            display: flex;
            gap: 10px;
            align-items: flex-end;
            background: var(--bg-tertiary);
            border: 1px solid var(--border-color);
            border-radius: 12px;
            padding: 8px 12px;
            transition: border-color 0.2s;
        }
        
        .input-wrapper:focus-within {
            border-color: var(--accent);
        }
        
        #messageInput {
            flex: 1;
            padding: 8px 4px;
            border: none;
            background: transparent;
            color: var(--text-primary);
            font-family: inherit;
            font-size: 13px;
            resize: none;
            min-height: 24px;
            max-height: 120px;
            line-height: 1.5;
        }
        
        #messageInput:focus { outline: none; }
        #messageInput::placeholder { color: var(--text-muted); }
        
        .input-toolbar {
            display: flex;
            align-items: center;
            justify-content: space-between;
            margin-top: 8px;
        }
        
        .toolbar-left { display: flex; gap: 8px; }
        
        #sendButton {
            width: 32px; height: 32px;
            border-radius: 8px;
            background: linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%);
            color: white;
            border: none;
            cursor: pointer;
            display: flex; align-items: center; justify-content: center;
            transition: all 0.2s;
        }
        
        #sendButton:hover:not(:disabled) {
            transform: scale(1.05);
        }
        
        #sendButton:disabled { opacity: 0.5; cursor: not-allowed; }
    </style>
</head>
<body>
    <div class="header">
        <div class="header-left">
            <div class="logo">⚡</div>
            <span class="header-title">Nora</span>
        </div>
        <div class="header-right">
            <button class="new-chat-btn" id="newChatBtn">+ New</button>
            <div class="mode-toggle">
                <button class="mode-btn" data-mode="ask" id="askModeBtn">Ask</button>
                <button class="mode-btn active" data-mode="agent" id="agentModeBtn">Agent</button>
            </div>
            <button class="settings-btn" id="settingsBtn">⚙</button>
            <div class="settings-panel" id="settingsPanel">
                <div class="settings-section">
                    <label class="settings-label">Available Tools</label>
                    <div class="tools-list" id="toolsList"></div>
                </div>
                <div class="settings-section">
                    <label class="settings-label">Custom System Prompt</label>
                    <textarea class="settings-textarea" id="customPrompt" placeholder="Add custom instructions..."></textarea>
                </div>
                <div class="settings-section">
                    <label class="settings-label">Forbidden Commands</label>
                    <textarea class="settings-textarea" id="forbiddenCmds" placeholder="rm -rf /"></textarea>
                </div>
            </div>
        </div>
    </div>

    <div class="chat-container" id="chatContainer">
        <div class="message assistant">
            <div class="message-wrapper">
                <div class="avatar assistant">⚡</div>
                <div class="message-content">
                    <div class="message-bubble">Hello! I'm Nora. How can I help you today?</div>
                </div>
            </div>
        </div>
    </div>

    <div class="input-container" id="inputContainer">
        <div class="drop-overlay" id="dropOverlay">
            <span>📎 Drop files to attach</span>
        </div>
        <div class="attached-files" id="attachedFiles"></div>
        <div class="input-wrapper">
            <textarea id="messageInput" placeholder="Ask me anything..." rows="1"></textarea>
            <input type="file" id="fileInput" multiple style="display: none;">
        </div>
        <div class="input-toolbar">
            <div class="toolbar-left">
                <button class="toolbar-btn" id="attachBtn">📎 Attach</button>
                <button class="toolbar-btn" id="thinkBtn">🧠 Think</button>
            </div>
            <button id="sendButton">→</button>
        </div>
    </div>

    <script>
        const vscode = acquireVsCodeApi();
        const chatContainer = document.getElementById('chatContainer');
        const messageInput = document.getElementById('messageInput');
        const sendButton = document.getElementById('sendButton');
        const askModeBtn = document.getElementById('askModeBtn');
        const agentModeBtn = document.getElementById('agentModeBtn');
        const settingsBtn = document.getElementById('settingsBtn');
        const settingsPanel = document.getElementById('settingsPanel');
        const toolsList = document.getElementById('toolsList');
        const customPrompt = document.getElementById('customPrompt');
        const forbiddenCmds = document.getElementById('forbiddenCmds');
        const newChatBtn = document.getElementById('newChatBtn');
        const attachBtn = document.getElementById('attachBtn');
        const thinkBtn = document.getElementById('thinkBtn');
        const fileInput = document.getElementById('fileInput');
        const attachedFilesEl = document.getElementById('attachedFiles');
        const dropOverlay = document.getElementById('dropOverlay');
        const inputContainer = document.getElementById('inputContainer');

        let currentMode = 'agent';
        let isProcessing = false;
        let currentAssistantMessage = null;
        let thinkingStartTime = null;
        let thinkingTimerInterval = null;
        let thinkMode = false;
        let attachedFiles = [];
        let tokenCount = 0;

        const cachedState = vscode.getState();
        if (cachedState) {
            thinkMode = cachedState.thinkMode || false;
            updateThinkButton();
        }

        const toolIcons = {
            'read_file': '📖', 'edit_file': '✏️', 'list_dir': '📁',
            'grep_search': '🔍', 'file_search': '📄', 'run_terminal_cmd': '▶️',
            'get_diagnostics': '⚠️', 'todo_write': '✅'
        };

        askModeBtn.addEventListener('click', () => setMode('ask'));
        agentModeBtn.addEventListener('click', () => setMode('agent'));

        function setMode(mode) {
            currentMode = mode;
            askModeBtn.classList.toggle('active', mode === 'ask');
            agentModeBtn.classList.toggle('active', mode === 'agent');
            vscode.postMessage({ type: 'setMode', mode });
        }

        thinkBtn.addEventListener('click', () => {
            thinkMode = !thinkMode;
            updateThinkButton();
            vscode.setState({ thinkMode });
            vscode.postMessage({ type: 'setThinkMode', enabled: thinkMode });
        });

        function updateThinkButton() {
            thinkBtn.classList.toggle('active', thinkMode);
        }

        newChatBtn.addEventListener('click', () => {
            vscode.postMessage({ type: 'newConversation' });
            attachedFiles = [];
            renderAttachedFiles();
        });

        attachBtn.addEventListener('click', () => fileInput.click());

        fileInput.addEventListener('change', (e) => {
            processFiles(Array.from(e.target.files));
            fileInput.value = '';
        });

        inputContainer.addEventListener('dragenter', (e) => {
            e.preventDefault();
            dropOverlay.classList.add('visible');
        });

        inputContainer.addEventListener('dragover', (e) => e.preventDefault());

        inputContainer.addEventListener('dragleave', (e) => {
            if (!inputContainer.contains(e.relatedTarget)) {
                dropOverlay.classList.remove('visible');
            }
        });

        inputContainer.addEventListener('drop', (e) => {
            e.preventDefault();
            dropOverlay.classList.remove('visible');
            processFiles(Array.from(e.dataTransfer.files));
        });

        function processFiles(files) {
            const remaining = 15 - attachedFiles.length;
            Promise.all(files.slice(0, remaining).map(file => new Promise((resolve) => {
                const reader = new FileReader();
                reader.onload = (e) => resolve({
                    name: file.name,
                    type: file.type || 'application/octet-stream',
                    data: e.target.result,
                    isImage: file.type.startsWith('image/')
                });
                reader.readAsDataURL(file);
            }))).then(newFiles => {
                attachedFiles = [...attachedFiles, ...newFiles];
                renderAttachedFiles();
            });
        }

        function renderAttachedFiles() {
            if (attachedFiles.length === 0) {
                attachedFilesEl.classList.remove('has-files');
                attachedFilesEl.innerHTML = '';
                return;
            }
            attachedFilesEl.classList.add('has-files');
            attachedFilesEl.innerHTML = attachedFiles.map((f, i) => 
                '<div class="attached-file">' +
                    '<span class="attached-file-name">' + escapeHtml(f.name) + '</span>' +
                    '<button class="attached-file-remove" onclick="removeFile(' + i + ')">✕</button>' +
                '</div>'
            ).join('');
        }

        window.removeFile = function(index) {
            attachedFiles.splice(index, 1);
            renderAttachedFiles();
        };

        settingsBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            settingsPanel.classList.toggle('open');
        });

        document.addEventListener('click', (e) => {
            if (!settingsPanel.contains(e.target) && e.target !== settingsBtn) {
                settingsPanel.classList.remove('open');
            }
        });

        customPrompt.addEventListener('blur', () => {
            vscode.postMessage({ type: 'saveCustomPrompt', prompt: customPrompt.value });
        });

        forbiddenCmds.addEventListener('blur', () => {
            vscode.postMessage({ type: 'saveForbiddenCommands', commands: forbiddenCmds.value.split('\\n').filter(c => c.trim()) });
        });

        messageInput.addEventListener('input', function() {
            this.style.height = 'auto';
            this.style.height = Math.min(this.scrollHeight, 120) + 'px';
        });

        messageInput.addEventListener('keydown', function(e) {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                sendMessage();
            }
        });

        sendButton.addEventListener('click', sendMessage);

        function sendMessage() {
            const text = messageInput.value.trim();
            if ((!text && attachedFiles.length === 0) || isProcessing) return;

            const payload = { type: 'prompt', text: text || 'Uploaded files', thinkMode: thinkMode };
            if (attachedFiles.length > 0) {
                payload.attachments = attachedFiles.map(f => ({
                    name: f.name, type: f.type,
                    data: f.data.split(',')[1] || f.data,
                    isImage: f.isImage
                }));
            }
            vscode.postMessage(payload);
            messageInput.value = '';
            messageInput.style.height = 'auto';
            attachedFiles = [];
            renderAttachedFiles();
        }

        function createUserMessage(content, files) {
            const div = document.createElement('div');
            div.className = 'message user';
            let fileHtml = '';
            if (files && files.length > 0) {
                fileHtml = '<div style="margin-top:6px;font-size:10px;color:var(--text-muted)">' + 
                    files.map(f => '📎 ' + escapeHtml(f.name)).join(', ') + '</div>';
            }
            div.innerHTML = '<div class="message-wrapper">' +
                '<div class="avatar user">👤</div>' +
                '<div class="message-content">' +
                    '<div class="message-bubble">' + escapeHtml(content) + fileHtml + '</div>' +
                '</div></div>';
            chatContainer.appendChild(div);
            scrollToBottom();
        }

        function createAssistantMessage() {
            const div = document.createElement('div');
            div.className = 'message assistant';
            const statusHtml = thinkMode ? 
                '<div class="reasoning-container visible" id="reasoningContainer">' +
                    '<div class="reasoning-header">' +
                        '<span class="reasoning-label" id="reasoningLabel">Reasoning</span>' +
                        '<span class="reasoning-timer" id="reasoningTimer">0.0s</span>' +
                        '<span class="reasoning-tokens" id="reasoningTokens">0 tokens</span>' +
                    '</div>' +
                    '<div class="reasoning-content">' +
                        '<span class="reasoning-text" id="reasoningText"></span><span class="cursor"></span>' +
                    '</div>' +
                '</div>' :
                '<div class="working-container visible" id="workingContainer">' +
                    '<span class="working-text">Working on it</span>' +
                    '<div class="working-dots">' +
                        '<div class="working-dot"></div>' +
                        '<div class="working-dot"></div>' +
                        '<div class="working-dot"></div>' +
                    '</div>' +
                '</div>';
            div.innerHTML = '<div class="message-wrapper">' +
                '<div class="avatar assistant">⚡</div>' +
                '<div class="message-content">' +
                    statusHtml +
                    '<div class="message-bubble" id="responseContent"></div>' +
                '</div></div>';
            chatContainer.appendChild(div);
            scrollToBottom();
            return div;
        }

        function createToolCard(name, status) {
            const icon = toolIcons[name] || '🔧';
            const div = document.createElement('div');
            div.className = 'tool-card';
            div.id = 'tool-' + name.replace(/[^a-zA-Z0-9]/g, '');
            div.innerHTML = '<div class="tool-header">' +
                '<span class="tool-name">' + icon + ' ' + escapeHtml(name) + '</span>' +
                '<span class="tool-status ' + status + '">' + (status === 'running' ? 'Running' : status) + '</span>' +
            '</div>';
            chatContainer.appendChild(div);
            scrollToBottom();
        }

        function updateToolCard(name, result, isError) {
            const card = document.getElementById('tool-' + name.replace(/[^a-zA-Z0-9]/g, ''));
            if (card) {
                const statusEl = card.querySelector('.tool-status');
                statusEl.className = 'tool-status ' + (isError ? 'error' : 'complete');
                statusEl.textContent = isError ? 'Error' : 'Done';
                if (result) {
                    const resultDiv = document.createElement('div');
                    resultDiv.className = 'tool-result';
                    resultDiv.textContent = result.length > 400 ? result.substring(0, 400) + '...' : result;
                    card.appendChild(resultDiv);
                }
            }
            scrollToBottom();
        }

        function createBlockedToolCard(name, reason) {
            const icon = toolIcons[name] || '🔧';
            const div = document.createElement('div');
            div.className = 'tool-card';
            div.innerHTML = '<div class="tool-header">' +
                '<span class="tool-name">' + icon + ' ' + escapeHtml(name) + '</span>' +
                '<span class="tool-status blocked">Blocked</span>' +
            '</div><div class="tool-result">' + escapeHtml(reason) + '</div>';
            chatContainer.appendChild(div);
            scrollToBottom();
        }

        function createErrorCard(message) {
            const div = document.createElement('div');
            div.className = 'error-card';
            div.textContent = '⚠️ ' + message;
            chatContainer.appendChild(div);
            scrollToBottom();
        }

        function startThinkingTimer() {
            thinkingStartTime = Date.now();
            tokenCount = 0;
            thinkingTimerInterval = setInterval(() => {
                const el = document.getElementById('reasoningTimer');
                if (el) el.textContent = ((Date.now() - thinkingStartTime) / 1000).toFixed(1) + 's';
            }, 100);
        }

        function stopThinkingTimer() {
            if (thinkingTimerInterval) {
                clearInterval(thinkingTimerInterval);
                thinkingTimerInterval = null;
            }
            const label = document.getElementById('reasoningLabel');
            if (label) label.classList.add('done');
            const working = document.getElementById('workingContainer');
            if (working) working.classList.remove('visible');
        }

        function scrollToBottom() {
            chatContainer.scrollTop = chatContainer.scrollHeight;
        }

        function escapeHtml(text) {
            const div = document.createElement('div');
            div.textContent = text;
            return div.innerHTML;
        }

        function renderTools(tools) {
            toolsList.innerHTML = tools.map(t => 
                '<div class="tool-badge">' + (toolIcons[t.name] || '🔧') + ' ' + t.name + '</div>'
            ).join('');
        }

        window.addEventListener('message', function(event) {
            const msg = event.data;
            switch (msg.type) {
                case 'init':
                    if (!msg.hasApiKey) {
                        chatContainer.innerHTML = '<div class="welcome-screen">' +
                            '<div class="welcome-logo">⚡</div>' +
                            '<h2 class="welcome-title">Welcome to Nora</h2>' +
                            '<p class="welcome-subtitle">Your intelligent coding assistant. Set your API key to get started.</p>' +
                            '<button class="api-key-btn" onclick="vscode.postMessage({type:\\'setApiKey\\'})">Set API Key</button>' +
                        '</div>';
                    }
                    if (msg.mode) setMode(msg.mode);
                    if (msg.tools) renderTools(msg.tools);
                    if (msg.customPrompt) customPrompt.value = msg.customPrompt;
                    if (msg.forbiddenCommands) forbiddenCmds.value = msg.forbiddenCommands.join('\\n');
                    if (msg.thinkMode !== undefined) {
                        thinkMode = msg.thinkMode;
                        updateThinkButton();
                    }
                    break;
                case 'userMessage':
                    createUserMessage(msg.content, msg.files);
                    break;
                case 'assistantStart':
                    isProcessing = true;
                    sendButton.disabled = true;
                    currentAssistantMessage = createAssistantMessage();
                    if (thinkMode) startThinkingTimer();
                    break;
                case 'assistantChunk':
                    if (currentAssistantMessage) {
                        const el = currentAssistantMessage.querySelector('#responseContent');
                        if (el) { el.innerHTML += escapeHtml(msg.content); scrollToBottom(); }
                    }
                    break;
                case 'reasoningChunk':
                    if (currentAssistantMessage && thinkMode) {
                        const el = currentAssistantMessage.querySelector('#reasoningText');
                        if (el) { el.textContent += msg.content; scrollToBottom(); }
                    }
                    break;
                case 'tokenUpdate':
                    const tokensEl = document.getElementById('reasoningTokens');
                    if (tokensEl) tokensEl.textContent = msg.count + ' tokens';
                    break;
                case 'assistantEnd':
                    isProcessing = false;
                    sendButton.disabled = false;
                    stopThinkingTimer();
                    currentAssistantMessage = null;
                    break;
                case 'toolCall':
                    createToolCard(msg.name, 'running');
                    break;
                case 'toolResult':
                    updateToolCard(msg.name, msg.result, false);
                    break;
                case 'toolError':
                    updateToolCard(msg.name, msg.error, true);
                    break;
                case 'toolBlocked':
                    createBlockedToolCard(msg.name, msg.reason);
                    break;
                case 'error':
                    createErrorCard(msg.message);
                    isProcessing = false;
                    sendButton.disabled = false;
                    stopThinkingTimer();
                    break;
                case 'clearChat':
                    chatContainer.innerHTML = '<div class="message assistant"><div class="message-wrapper">' +
                        '<div class="avatar assistant">⚡</div><div class="message-content">' +
                        '<div class="message-bubble">Chat cleared. How can I help?</div></div></div></div>';
                    break;
                case 'apiKeySet':
                    location.reload();
                    break;
            }
        });

        vscode.postMessage({ type: 'ready' });
    </script>
</body>
</html>`;
    }
}
