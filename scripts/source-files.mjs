import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const GIT_MAX_BUFFER = 64 * 1024 * 1024;

/**
 * Selector that reads a file from the working tree.
 */
const WORKTREE_SELECTOR = { kind: 'worktree' };

/**
 * Reads one source file using the requested selector.
 *
 * @param {string} cwd Working directory.
 * @param {string} relativePath Repository-relative file path.
 * @param {{kind: string, sha?: string}} selector Source selector.
 * @returns {string} File text.
 */
export function readSource(cwd, relativePath, selector = WORKTREE_SELECTOR) {
    if (selector.kind === 'worktree') {
        try {
            return fs.readFileSync(path.join(cwd, relativePath), 'utf8');
        } catch (error) {
            if (error.code === 'ENOENT') {
                throw new Error(`Cannot read ${relativePath}: file not found.`);
            }

            throw new Error(`Cannot read ${relativePath}: ${error.message}`);
        }
    }

    let revision;
    let source;

    if (selector.kind === 'index') {
        revision = `:${relativePath}`;
        source = 'the index';
    } else if (selector.kind === 'rev') {
        revision = `${selector.sha}:${relativePath}`;
        source = selector.sha;
    } else {
        throw new Error(`Unknown source selector: ${selector.kind}`);
    }

    try {
        return execFileSync('git', ['show', revision], {
            cwd,
            encoding: 'utf8',
            maxBuffer: GIT_MAX_BUFFER,
            stdio: ['ignore', 'pipe', 'pipe'],
        });
    } catch (error) {
        const detail = `${error.stderr || error.message}`.trim();

        throw new Error(`Cannot read ${relativePath} from ${source}: ${detail}`);
    }
}

/**
 * Reads and parses one JSON source file using the requested selector.
 *
 * @param {string} cwd Working directory.
 * @param {string} relativePath Repository-relative file path.
 * @param {{kind: string, sha?: string}} selector Source selector.
 * @returns {{text: string, data: any}} File text and parsed data.
 */
export function loadSource(cwd, relativePath, selector = WORKTREE_SELECTOR) {
    const text = readSource(cwd, relativePath, selector);

    let data;

    try {
        data = JSON.parse(text);
    } catch (error) {
        throw new Error(`Cannot parse ${relativePath}: ${error.message}`);
    }

    return { data, text };
}

/**
 * Checks whether a source file exists for the requested selector.
 *
 * @param {string} cwd Working directory.
 * @param {string} relativePath Repository-relative file path.
 * @param {{kind: string, sha?: string}} selector Source selector.
 * @returns {boolean} True when the file exists.
 */
export function sourceExists(cwd, relativePath, selector = WORKTREE_SELECTOR) {
    if (selector.kind === 'worktree') {
        return fs.existsSync(path.join(cwd, relativePath));
    }

    let revision;

    if (selector.kind === 'index') {
        revision = `:${relativePath}`;
    } else if (selector.kind === 'rev') {
        revision = `${selector.sha}:${relativePath}`;
    } else {
        throw new Error(`Unknown source selector: ${selector.kind}`);
    }

    try {
        execFileSync('git', ['cat-file', '-e', revision], {
            cwd,
            stdio: 'ignore',
        });

        return true;
    } catch (error) {
        return false;
    }
}

/**
 * Gets a 1-based line number for a text fragment.
 *
 * @param {string} text File text.
 * @param {string} needle Text fragment.
 * @returns {number|null} Line number or null.
 */
export function findLine(text, needle) {
    const index = text.indexOf(needle);

    if (index === -1) {
        return null;
    }

    let line = 1;

    for (let i = 0; i < index; i += 1) {
        if (text[i] === '\n') {
            line += 1;
        }
    }

    return line;
}

/**
 * Parses the shared `--staged` and `--rev <sha>` selector flags.
 *
 * Flags that are not selectors are returned in `remaining`, so callers can
 * parse their own flags.
 *
 * @param {string[]} args Command line arguments.
 * @returns {{selector: object|null, remaining: string[], error?: string}} Parsed arguments.
 */
export function parseSelector(args) {
    let selector = WORKTREE_SELECTOR;
    const remaining = [];

    for (let index = 0; index < args.length; index += 1) {
        const arg = args[index];

        if (arg === '--staged') {
            if (selector.kind !== 'worktree') {
                return { error: 'Only one of --staged and --rev can be used.' };
            }

            selector = { kind: 'index' };
        } else if (arg === '--rev') {
            const sha = args[index + 1];

            if (selector.kind !== 'worktree') {
                return { error: 'Only one of --staged and --rev can be used.' };
            }

            if (typeof sha !== 'string' || sha === '' || sha.startsWith('--')) {
                return { error: '--rev requires a commit SHA.' };
            }

            selector = { kind: 'rev', sha };
            index += 1;
        } else {
            remaining.push(arg);
        }
    }

    return { remaining, selector };
}
