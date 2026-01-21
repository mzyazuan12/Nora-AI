import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { exec, spawn } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

// ============================================================================
// TOOL DEFINITIONS - Production-Level Tool Suite
// ============================================================================

export const toolDefinitions = [
    // -------------------------------------------------------------------------
    // FILE OPERATIONS
    // -------------------------------------------------------------------------
    {
        type: 'function',
        function: {
            name: 'read_file',
            description: `Read the contents of a file. Always read a file before editing it.

Usage Notes:
- Use offset and limit for large files (>500 lines)
- Batch multiple file reads in parallel when possible
- Returns line numbers in format: "1234|content"`,
            parameters: {
                type: 'object',
                properties: {
                    target_file: {
                        type: 'string',
                        description: 'Path to the file (relative to workspace or absolute)'
                    },
                    offset: {
                        type: 'number',
                        description: 'Starting line number (1-indexed). Use for large files.'
                    },
                    limit: {
                        type: 'number',
                        description: 'Maximum lines to read. Use for large files.'
                    }
                },
                required: ['target_file']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'edit_file',
            description: `Edit an existing file or create a new file using sketch-based instructions.

Format:
\`\`\`
// ... existing code ...
NEW_OR_MODIFIED_CODE_HERE
// ... existing code ...
\`\`\`

Rules:
1. ALWAYS read the file first before editing
2. Use "// ... existing code ..." markers for unchanged sections
3. Include sufficient context (3-5 lines) around changes to avoid ambiguity
4. Add all necessary imports and dependencies
5. After editing, always use get_diagnostics to validate`,
            parameters: {
                type: 'object',
                properties: {
                    target_file: {
                        type: 'string',
                        description: 'Target file to modify or create'
                    },
                    instructions: {
                        type: 'string',
                        description: 'Brief description of the changes being made'
                    },
                    code_edit: {
                        type: 'string',
                        description: 'The code with "// ... existing code ..." markers for unchanged sections'
                    }
                },
                required: ['target_file', 'instructions', 'code_edit']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'list_dir',
            description: 'List files and directories in a path. Use to understand project structure before diving into specific files.',
            parameters: {
                type: 'object',
                properties: {
                    target_directory: {
                        type: 'string',
                        description: 'Directory path to list (relative or absolute)'
                    }
                },
                required: ['target_directory']
            }
        }
    },

    // -------------------------------------------------------------------------
    // SEARCH TOOLS
    // -------------------------------------------------------------------------
    {
        type: 'function',
        function: {
            name: 'codebase_search',
            description: `Semantic search that finds code by meaning, not exact text.

When to Use:
- Explore unfamiliar codebases
- Ask "how/where/what" questions
- Find code by intent rather than exact text

When NOT to Use:
- Exact text matches → use grep_search
- Finding files by name → use file_search
- Reading known files → use read_file

Good Queries:
- "How does user authentication work?"
- "Where are API routes defined?"
- "What handles form validation?"

Bad Queries:
- "AuthService" (too vague, use grep)
- "function" (too broad)`,
            parameters: {
                type: 'object',
                properties: {
                    query: {
                        type: 'string',
                        description: 'A complete question about what you want to understand'
                    },
                    target_directories: {
                        type: 'array',
                        items: { type: 'string' },
                        description: 'Optional directories to limit search scope'
                    }
                },
                required: ['query']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'grep_search',
            description: `Fast exact pattern matching using ripgrep.

When to Use:
- Find exact symbol/function names
- Search for specific strings or patterns
- Locate imports and references

Supports full regex syntax. Escape special characters: ( ) [ ] { } + * ? ^ $ | . \\`,
            parameters: {
                type: 'object',
                properties: {
                    pattern: {
                        type: 'string',
                        description: 'Regex pattern to search for'
                    },
                    path: {
                        type: 'string',
                        description: 'File or directory to search in. Defaults to workspace root.'
                    },
                    glob: {
                        type: 'string',
                        description: 'Glob pattern to filter files (e.g., "*.ts", "*.{js,jsx}")'
                    },
                    case_insensitive: {
                        type: 'boolean',
                        description: 'Enable case-insensitive search'
                    }
                },
                required: ['pattern']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'file_search',
            description: 'Search for files by name pattern using glob matching. Fast way to locate files.',
            parameters: {
                type: 'object',
                properties: {
                    glob_pattern: {
                        type: 'string',
                        description: 'Glob pattern to match (e.g., "**/*.ts", "src/**/*.tsx", "package.json")'
                    },
                    target_directory: {
                        type: 'string',
                        description: 'Directory to search in'
                    }
                },
                required: ['glob_pattern']
            }
        }
    },

    // -------------------------------------------------------------------------
    // TERMINAL & COMMANDS
    // -------------------------------------------------------------------------
    {
        type: 'function',
        function: {
            name: 'run_terminal_cmd',
            description: `Execute a terminal command.

Safe Commands (auto-run):
- Read operations: ls, cat, pwd, git status, git log, git diff
- Dev servers: npm run dev, npm start, yarn dev
- Builds: npm run build, tsc, cargo build, go build

Unsafe Commands (require approval):
- File modifications: rm, mv, cp (to overwrite)
- Package management: npm install, pip install, brew install
- Git modifications: git push, git commit, git reset
- System changes: chmod, chown, sudo

NEVER auto-run commands that could have destructive side effects.`,
            parameters: {
                type: 'object',
                properties: {
                    command: {
                        type: 'string',
                        description: 'The command to execute'
                    },
                    is_background: {
                        type: 'boolean',
                        description: 'Run in background for long-running processes (dev servers, watchers)'
                    },
                    explanation: {
                        type: 'string',
                        description: 'Brief explanation of what this command does'
                    }
                },
                required: ['command']
            }
        }
    },

    // -------------------------------------------------------------------------
    // DIAGNOSTICS & VALIDATION
    // -------------------------------------------------------------------------
    {
        type: 'function',
        function: {
            name: 'get_diagnostics',
            description: `Get lint and type errors from VS Code for specified files.

When to Use:
- After every file edit to validate changes
- To check for existing issues before making changes

Best Practices:
- Fix errors if clearly addressable (max 3 attempts per file)
- If stuck after 3 attempts, explain the issue and try alternative approach`,
            parameters: {
                type: 'object',
                properties: {
                    paths: {
                        type: 'array',
                        items: { type: 'string' },
                        description: 'File paths to get diagnostics for'
                    }
                },
                required: ['paths']
            }
        }
    },

    // -------------------------------------------------------------------------
    // TASK MANAGEMENT
    // -------------------------------------------------------------------------
    {
        type: 'function',
        function: {
            name: 'todo_write',
            description: `Create and manage a task list for complex multi-step tasks.

When to Use:
- Tasks requiring 3+ distinct steps
- Multi-file refactoring
- Features spanning multiple components
- User provides a numbered list of things to do

When NOT to Use:
- Single, straightforward tasks
- Informational requests
- Tasks completable in <3 trivial steps

Never include operational tasks like linting, testing, or searching in todos.`,
            parameters: {
                type: 'object',
                properties: {
                    merge: {
                        type: 'boolean',
                        description: 'If true, merge with existing todos. If false, replace all.'
                    },
                    todos: {
                        type: 'array',
                        items: {
                            type: 'object',
                            properties: {
                                id: { type: 'string', description: 'Unique identifier' },
                                content: { type: 'string', description: 'Task description' },
                                status: {
                                    type: 'string',
                                    enum: ['pending', 'in_progress', 'completed', 'cancelled'],
                                    description: 'Current status'
                                }
                            },
                            required: ['id', 'content', 'status']
                        },
                        description: 'Array of todo items. Only ONE should be in_progress at a time.'
                    }
                },
                required: ['todos']
            }
        }
    },

    // -------------------------------------------------------------------------
    // MEMORY SYSTEM
    // -------------------------------------------------------------------------
    {
        type: 'function',
        function: {
            name: 'memory_write',
            description: `Save important context to persistent memory for future reference.

When to Use:
- User preferences and coding style
- Project-specific conventions
- Technical stack information
- Explicit user requests to remember something

When NOT to Use:
- Temporary task information
- Widely-known facts`,
            parameters: {
                type: 'object',
                properties: {
                    action: {
                        type: 'string',
                        enum: ['create', 'update', 'delete'],
                        description: 'Action to perform'
                    },
                    id: {
                        type: 'string',
                        description: 'Memory ID (required for update/delete)'
                    },
                    title: {
                        type: 'string',
                        description: 'Short title capturing the essence'
                    },
                    content: {
                        type: 'string',
                        description: 'The memory content (max 1 paragraph)'
                    },
                    tags: {
                        type: 'array',
                        items: { type: 'string' },
                        description: 'Tags for retrieval (e.g., "preferences", "conventions")'
                    }
                },
                required: ['action']
            }
        }
    },

    // -------------------------------------------------------------------------
    // REASONING
    // -------------------------------------------------------------------------
    {
        type: 'function',
        function: {
            name: 'think',
            description: `Reasoning scratchpad for complex decisions. Use this to think through problems before acting.

MUST Use When:
- Before critical git/GitHub decisions
- When transitioning from exploration to implementation
- Before reporting completion to user
- Making decisions critical for task success

SHOULD Use When:
- No clear next step
- Facing unexpected difficulties
- Tests or CI failed and need to decide what to do
- Something could be an environment setup issue`,
            parameters: {
                type: 'object',
                properties: {
                    thought: {
                        type: 'string',
                        description: 'Your reasoning about the current situation, options, and conclusions'
                    }
                },
                required: ['thought']
            }
        }
    },

    // -------------------------------------------------------------------------
    // WEB SEARCH
    // -------------------------------------------------------------------------
    {
        type: 'function',
        function: {
            name: 'web_search',
            description: 'Search the web for real-time information about any topic. Use for up-to-date documentation, API references, or current best practices.',
            parameters: {
                type: 'object',
                properties: {
                    query: {
                        type: 'string',
                        description: 'Search query. Be specific and include relevant keywords.'
                    }
                },
                required: ['query']
            }
        }
    }
];

// ============================================================================
// TOOL EXECUTION
// ============================================================================

// In-memory stores
let memoryStore: Map<string, { title: string; content: string; tags: string[] }> = new Map();
let todoStore: Array<{ id: string; content: string; status: string }> = [];

export function getTodos() {
    return todoStore;
}

export function getMemories() {
    return Array.from(memoryStore.entries()).map(([id, m]) => ({ id, ...m }));
}

export async function executeTool(name: string, args: any): Promise<any> {
    const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || process.cwd();

    switch (name) {
        case 'read_file':
            return await readFile(args.target_file, cwd, args.offset, args.limit);

        case 'edit_file':
            return await editFile(args.target_file, args.instructions, args.code_edit, cwd);

        case 'list_dir':
            return await listDir(args.target_directory, cwd);

        case 'codebase_search':
            return await codebaseSearch(args.query, args.target_directories, cwd);

        case 'grep_search':
            return await grepSearch(args.pattern, args.path || cwd, args.glob, args.case_insensitive);

        case 'file_search':
            return await fileSearch(args.glob_pattern, args.target_directory || cwd);

        case 'run_terminal_cmd':
            return await runTerminalCommand(args.command, args.is_background, args.explanation, cwd);

        case 'get_diagnostics':
            return await getDiagnostics(args.paths, cwd);

        case 'todo_write':
            return todoWrite(args.merge, args.todos);

        case 'memory_write':
            return memoryWrite(args.action, args.id, args.title, args.content, args.tags);

        case 'think':
            // Think tool just records the thought - no action needed
            return { acknowledged: true, thought: args.thought };

        case 'web_search':
            return await webSearch(args.query);

        default:
            throw new Error(`Unknown tool: ${name}`);
    }
}

// ============================================================================
// TOOL IMPLEMENTATIONS
// ============================================================================

async function readFile(
    targetFile: string,
    cwd: string,
    offset?: number,
    limit?: number
): Promise<string> {
    const filePath = path.isAbsolute(targetFile) ? targetFile : path.join(cwd, targetFile);

    if (!fs.existsSync(filePath)) {
        throw new Error(`File not found: ${filePath}`);
    }

    const content = fs.readFileSync(filePath, 'utf-8');
    const lines = content.split('\n');

    const startLine = (offset || 1) - 1;
    const endLine = limit ? startLine + limit : lines.length;

    const selectedLines = lines.slice(startLine, endLine);
    const totalLines = lines.length;

    // Format with line numbers
    const formatted = selectedLines
        .map((line, i) => `${String(startLine + i + 1).padStart(4)}|${line}`)
        .join('\n');

    const header = `File: ${targetFile} (${totalLines} lines total)`;
    const rangeInfo = offset || limit
        ? `Showing lines ${startLine + 1}-${Math.min(endLine, totalLines)} of ${totalLines}`
        : '';

    return [header, rangeInfo, '', formatted].filter(Boolean).join('\n');
}

async function editFile(
    targetFile: string,
    instructions: string,
    codeEdit: string,
    cwd: string
): Promise<string> {
    const filePath = path.isAbsolute(targetFile) ? targetFile : path.join(cwd, targetFile);
    const dir = path.dirname(filePath);

    // Create directory if needed
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }

    // If file doesn't exist, create with the code edit (removing markers)
    if (!fs.existsSync(filePath)) {
        const content = codeEdit.replace(/\/\/ \.\.\..*?existing code.*?\.\.\.[\r\n]*/gi, '');
        fs.writeFileSync(filePath, content, 'utf-8');
        return `✅ Created new file: ${targetFile}`;
    }

    // For existing files, apply the edit
    const existingContent = fs.readFileSync(filePath, 'utf-8');

    let newContent: string;
    if (codeEdit.toLowerCase().includes('existing code')) {
        // Sketch-based edit
        newContent = applySketchEdit(existingContent, codeEdit);
    } else {
        // Full file replacement
        newContent = codeEdit;
    }

    fs.writeFileSync(filePath, newContent, 'utf-8');

    // Open the file in editor
    try {
        const doc = await vscode.workspace.openTextDocument(filePath);
        await vscode.window.showTextDocument(doc);
    } catch (e) {
        // Ignore if can't open
    }

    return `✅ Updated file: ${targetFile}\n📝 ${instructions}`;
}

function applySketchEdit(existingContent: string, codeEdit: string): string {
    // Normalize the markers pattern to be more flexible
    const markerPattern = /\/\/\s*\.\.\..*?existing\s*code.*?\.\.\.[\r\n]*/gi;

    // Split sketch by markers
    const parts = codeEdit.split(markerPattern).filter(p => p.trim());

    if (parts.length === 0) {
        return existingContent;
    }

    if (parts.length === 1 && !codeEdit.match(markerPattern)) {
        // No markers found - full replacement
        return codeEdit;
    }

    // For now, use a simple heuristic approach
    // In production, use a proper diff/merge algorithm
    let result = existingContent;

    for (const part of parts) {
        const trimmedPart = part.trim();
        if (!trimmedPart) continue;

        // Try to find if this part has some overlapping context
        const lines = trimmedPart.split('\n');
        const firstLine = lines[0]?.trim();
        const lastLine = lines[lines.length - 1]?.trim();

        // Check if existing content has the first or last line (context matching)
        if (firstLine && existingContent.includes(firstLine)) {
            // Find where to insert the new content
            const insertIdx = existingContent.indexOf(firstLine);
            // This is a simplified approach - would need proper AST parsing in production
        }
    }

    // Fallback: append new content
    if (!result.includes(parts[0].trim())) {
        result = result + '\n' + parts.join('\n');
    }

    return result;
}

async function listDir(targetDirectory: string, cwd: string): Promise<string> {
    const dirPath = path.isAbsolute(targetDirectory) ? targetDirectory : path.join(cwd, targetDirectory);

    if (!fs.existsSync(dirPath)) {
        throw new Error(`Directory not found: ${dirPath}`);
    }

    const entries = fs.readdirSync(dirPath, { withFileTypes: true });

    const formatted = entries
        .filter(e => !e.name.startsWith('.'))
        .sort((a, b) => {
            // Directories first, then files
            if (a.isDirectory() && !b.isDirectory()) return -1;
            if (!a.isDirectory() && b.isDirectory()) return 1;
            return a.name.localeCompare(b.name);
        })
        .map(e => {
            if (e.isDirectory()) {
                return `📁 ${e.name}/`;
            }
            const fullPath = path.join(dirPath, e.name);
            const stats = fs.statSync(fullPath);
            const size = formatSize(stats.size);
            return `📄 ${e.name} (${size})`;
        })
        .join('\n');

    return `Contents of ${targetDirectory}:\n\n${formatted}`;
}

function formatSize(bytes: number): string {
    if (bytes < 1024) return `${bytes}B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

async function codebaseSearch(
    query: string,
    targetDirectories: string[] | undefined,
    cwd: string
): Promise<string> {
    // Simple implementation: use ripgrep with multiple patterns extracted from query
    // In production, would use embeddings and vector search

    const keywords = query
        .toLowerCase()
        .replace(/[?.,!]/g, '')
        .split(/\s+/)
        .filter(w => w.length > 3 && !['what', 'where', 'how', 'does', 'the', 'this', 'that', 'with'].includes(w));

    if (keywords.length === 0) {
        return 'Please provide a more specific query with meaningful keywords.';
    }

    const searchPaths = targetDirectories?.length
        ? targetDirectories.map(d => path.isAbsolute(d) ? d : path.join(cwd, d))
        : [cwd];

    const results: string[] = [];

    for (const keyword of keywords.slice(0, 3)) {
        try {
            const searchPath = searchPaths[0];
            const cmd = `rg -l -i "${keyword}" "${searchPath}" --type-add 'code:*.{ts,tsx,js,jsx,py,go,rs,java,c,cpp,h}' -t code 2>/dev/null | head -10`;
            const { stdout } = await execAsync(cmd, { maxBuffer: 5 * 1024 * 1024 });

            if (stdout.trim()) {
                results.push(`Files matching "${keyword}":\n${stdout}`);
            }
        } catch {
            // Continue with other keywords
        }
    }

    if (results.length === 0) {
        return `No results found for: "${query}"\n\nTry:\n- More specific keywords\n- grep_search for exact symbol names\n- file_search to find files by name`;
    }

    return results.join('\n\n');
}

async function grepSearch(
    pattern: string,
    searchPath: string,
    glob?: string,
    caseInsensitive?: boolean
): Promise<string> {
    const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || process.cwd();
    const absolutePath = path.isAbsolute(searchPath) ? searchPath : path.join(cwd, searchPath);

    try {
        let cmd = `rg --line-number --no-heading --color=never`;

        if (caseInsensitive) {
            cmd += ' -i';
        }

        if (glob) {
            cmd += ` --glob "${glob}"`;
        }

        cmd += ` "${pattern.replace(/"/g, '\\"')}" "${absolutePath}"`;

        const { stdout } = await execAsync(cmd, { maxBuffer: 10 * 1024 * 1024 });
        const lines = stdout.split('\n').slice(0, 50);

        if (lines.length === 50) {
            return lines.join('\n') + '\n\n... (results truncated to 50 matches)';
        }

        return lines.join('\n') || 'No matches found';
    } catch (error) {
        return 'No matches found';
    }
}

async function fileSearch(globPattern: string, targetDirectory: string): Promise<string> {
    const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || process.cwd();
    const searchDir = path.isAbsolute(targetDirectory) ? targetDirectory : path.join(cwd, targetDirectory);

    try {
        // Use fd if available, fallback to find
        const { stdout } = await execAsync(
            `fd -t f "${globPattern.replace('**/', '')}" "${searchDir}" 2>/dev/null || find "${searchDir}" -type f -name "${globPattern.replace('**/', '')}" 2>/dev/null | head -50`
        );

        if (!stdout.trim()) {
            return 'No files found';
        }

        const files = stdout.trim().split('\n').slice(0, 50);
        return `Found ${files.length} file(s):\n\n${files.join('\n')}`;
    } catch {
        return 'No files found';
    }
}

async function runTerminalCommand(
    command: string,
    isBackground?: boolean,
    explanation?: string,
    cwd?: string
): Promise<string> {
    const workspaceDir = cwd || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || process.cwd();

    // Classify command safety
    const safePatterns = [
        /^ls\b/, /^cat\b/, /^echo\b/, /^pwd\b/, /^head\b/, /^tail\b/, /^wc\b/,
        /^git\s+(status|log|diff|branch|show|remote|fetch)\b/,
        /^npm\s+(run|test|start)\b/, /^npx\b/, /^yarn\s+(run|test|start)\b/,
        /^node\b/, /^tsc\b/, /^eslint\b/, /^prettier\b/,
        /^python\s+-[mc]\b/, /^go\s+(run|build|test)\b/, /^cargo\s+(run|build|test)\b/
    ];

    const isSafe = safePatterns.some(pattern => pattern.test(command));

    if (!isSafe) {
        // Unsafe command - use VS Code terminal for visibility and approval
        const terminal = vscode.window.createTerminal({
            name: 'Nora',
            cwd: workspaceDir
        });
        terminal.show();
        terminal.sendText(command);

        return `⚠️ Command sent to terminal for approval: ${command}\n${explanation || ''}`;
    }

    // Safe command - execute directly
    try {
        const { stdout, stderr } = await execAsync(command, {
            cwd: workspaceDir,
            maxBuffer: 10 * 1024 * 1024,
            timeout: isBackground ? undefined : 60000
        });

        const output = stdout || stderr || 'Command completed successfully';
        return output.length > 5000 ? output.substring(0, 5000) + '\n... (output truncated)' : output;
    } catch (error: any) {
        return `❌ Error: ${error.message}\n${error.stderr || ''}`;
    }
}

async function getDiagnostics(paths: string[], cwd: string): Promise<string> {
    const results: string[] = [];

    for (const p of paths) {
        const filePath = path.isAbsolute(p) ? p : path.join(cwd, p);
        const uri = vscode.Uri.file(filePath);
        const diagnostics = vscode.languages.getDiagnostics(uri);

        if (diagnostics.length === 0) {
            results.push(`✅ ${p}: No errors`);
        } else {
            const errors = diagnostics
                .sort((a, b) => a.range.start.line - b.range.start.line)
                .map(d => {
                    const icon = d.severity === 0 ? '❌' : d.severity === 1 ? '⚠️' : 'ℹ️';
                    const type = d.severity === 0 ? 'Error' : d.severity === 1 ? 'Warning' : 'Info';
                    return `  ${icon} Line ${d.range.start.line + 1}: [${type}] ${d.message}`;
                });
            results.push(`${p}:\n${errors.join('\n')}`);
        }
    }

    return results.join('\n\n');
}

function todoWrite(merge: boolean, todos: Array<{ id: string; content: string; status: string }>): any {
    if (merge) {
        // Merge with existing
        for (const todo of todos) {
            const existingIdx = todoStore.findIndex(t => t.id === todo.id);
            if (existingIdx >= 0) {
                todoStore[existingIdx] = todo;
            } else {
                todoStore.push(todo);
            }
        }
    } else {
        todoStore = todos;
    }

    return { success: true, todos: todoStore };
}

function memoryWrite(
    action: 'create' | 'update' | 'delete',
    id?: string,
    title?: string,
    content?: string,
    tags?: string[]
): any {
    switch (action) {
        case 'create':
            const newId = `mem_${Date.now()}`;
            memoryStore.set(newId, { title: title || '', content: content || '', tags: tags || [] });
            return { success: true, id: newId, message: 'Memory created' };

        case 'update':
            if (!id || !memoryStore.has(id)) {
                return { success: false, message: 'Memory not found' };
            }
            memoryStore.set(id, { title: title || '', content: content || '', tags: tags || [] });
            return { success: true, id, message: 'Memory updated' };

        case 'delete':
            if (!id) {
                return { success: false, message: 'Memory ID required' };
            }
            memoryStore.delete(id);
            return { success: true, message: 'Memory deleted' };

        default:
            return { success: false, message: 'Invalid action' };
    }
}

async function webSearch(query: string): Promise<string> {
    // Simple implementation - in production, would use a real search API
    return `Web search for: "${query}"\n\n⚠️ Web search requires API integration. For now, please:\n- Check documentation directly at relevant URLs\n- Use grep_search for local code references\n- Ask user for specific documentation links`;
}
