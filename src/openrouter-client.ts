import * as vscode from 'vscode';

export interface ChatMessage {
    role: 'system' | 'user' | 'assistant' | 'tool';
    content: string;
    tool_calls?: ToolCall[];
    tool_call_id?: string;
    name?: string;
}

export interface ToolCall {
    id: string;
    type: 'function';
    function: {
        name: string;
        arguments: string;
    };
}

export interface StreamChunk {
    choices: Array<{
        delta: {
            content?: string;
            tool_calls?: Array<{
                index: number;
                id?: string;
                function?: {
                    name?: string;
                    arguments?: string;
                };
            }>;
        };
        finish_reason?: string;
    }>;
}

export class OpenRouterClient {
    private apiKey: string;
    private baseUrl = 'https://openrouter.ai/api/v1';

    constructor(apiKey: string) {
        this.apiKey = apiKey;
    }

    async *streamChat(
        messages: ChatMessage[],
        tools?: any[],
        model?: string
    ): AsyncGenerator<StreamChunk, void, unknown> {
        const config = vscode.workspace.getConfiguration('nexusAI');
        const selectedModel = model || config.get<string>('model') || 'xiaomi/mimo-v2-flash:free';

        const response = await fetch(`${this.baseUrl}/chat/completions`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${this.apiKey}`,
                'Content-Type': 'application/json',
                'HTTP-Referer': 'https://nexus-ai.dev',
                'X-Title': 'Nora VS Code Extension'
            },
            body: JSON.stringify({
                model: selectedModel,
                messages,
                tools,
                stream: true,
                max_tokens: 8192
            })
        });

        if (!response.ok) {
            const error = await response.text();
            throw new Error(`OpenRouter API error: ${response.status} - ${error}`);
        }

        const reader = response.body?.getReader();
        if (!reader) {
            throw new Error('No response body');
        }

        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';

            for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed || trimmed === 'data: [DONE]') continue;
                if (!trimmed.startsWith('data: ')) continue;

                try {
                    const json = JSON.parse(trimmed.slice(6));
                    yield json as StreamChunk;
                } catch {
                    // Skip invalid JSON
                }
            }
        }
    }

    async chat(
        messages: ChatMessage[],
        tools?: any[],
        model?: string
    ): Promise<{ content: string; tool_calls?: ToolCall[] }> {
        const config = vscode.workspace.getConfiguration('nexusAI');
        const selectedModel = model || config.get<string>('model') || 'anthropic/claude-sonnet-4-20250514';

        const response = await fetch(`${this.baseUrl}/chat/completions`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${this.apiKey}`,
                'Content-Type': 'application/json',
                'HTTP-Referer': 'https://nexus-ai.dev',
                'X-Title': 'Nora VS Code Extension'
            },
            body: JSON.stringify({
                model: selectedModel,
                messages,
                tools,
                max_tokens: 8192
            })
        });

        if (!response.ok) {
            const error = await response.text();
            throw new Error(`OpenRouter API error: ${response.status} - ${error}`);
        }

        const data = await response.json() as { choices?: Array<{ message?: { content?: string; tool_calls?: ToolCall[] } }> };
        const choice = data.choices?.[0];

        return {
            content: choice?.message?.content || '',
            tool_calls: choice?.message?.tool_calls
        };
    }
}
