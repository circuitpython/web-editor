import { constants } from "node:fs";
import { lstat, mkdir, open, rename, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { AI_PROVIDER_IDS } from "../../js/common/ai-providers.js";
import { validateProvider, validateApiKey } from "./providers.js";

const FILE_LIMIT = 4096;
const KEY_STORE_FILENAME = "ai-integration-keys.json";
const LEGACY_KEY_STORE_FILENAME = "ask-ai-keys.json";
const pending = new Map();

export class KeyStoreError extends Error {
    constructor(message = "Could not access local API key storage.") {
        super(message);
        this.name = "KeyStoreError";
        this.status = 500;
    }
}

export function defaultKeyStorePath() {
    const base = process.platform === "darwin"
        ? join(homedir(), "Library", "Application Support", "CircuitPython Web Editor")
        : process.platform === "win32"
            ? join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "CircuitPython Web Editor")
            : join(homedir(), ".config", "circuitpython-web-editor");
    return join(base, KEY_STORE_FILENAME);
}

function privateEntry(stat, mode, directory = false) {
    const owned = typeof process.getuid !== "function" || stat.uid === process.getuid();
    const privateMode = process.platform === "win32" || (stat.mode & 0o777) === mode;
    if (!owned || !privateMode || stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)) {
        throw new KeyStoreError("Local API key storage must be a private, owned directory and regular file (0700/0600 on POSIX), without symlinks.");
    }
}

// All store instances in this process serialize operations for the same file.
async function serialized(filePath, operation) {
    const result = (pending.get(filePath) || Promise.resolve()).then(operation);
    const tail = result.catch(() => {});
    pending.set(filePath, tail);
    try {
        return await result;
    } catch (error) {
        if (error instanceof KeyStoreError) throw error;
        throw new KeyStoreError();
    } finally {
        if (pending.get(filePath) === tail) pending.delete(filePath);
    }
}

/** The only method that returns a secret is get(), for the server-side adapter. */
export function createKeyStore({filePath = defaultKeyStorePath()} = {}) {
    filePath = resolve(filePath);
    const directory = dirname(filePath);
    const legacyFilePath = basename(filePath) === KEY_STORE_FILENAME
        ? join(directory, LEGACY_KEY_STORE_FILENAME) : null;
    const flags = keys => Object.fromEntries(AI_PROVIDER_IDS.map(provider => [provider, Object.hasOwn(keys, provider)]));

    async function prepareDirectory(create = false) {
        if (create) await mkdir(directory, {recursive: true, mode: 0o700});
        let entry;
        try { entry = await lstat(directory); } catch (error) {
            if (!create && error.code === "ENOENT") return false;
            throw error;
        }
        privateEntry(entry, 0o700, true);
        return true;
    }

    async function readKeys(path) {
        let handle;
        try {
            try {
                privateEntry(await lstat(path), 0o600);
                handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
            } catch (error) {
                if (error.code === "ENOENT") return null;
                throw error;
            }
            privateEntry(await handle.stat(), 0o600);
            const buffer = Buffer.alloc(FILE_LIMIT + 1);
            let length = 0;
            while (length < buffer.length) {
                const {bytesRead} = await handle.read(buffer, length, buffer.length - length, length);
                if (!bytesRead) break;
                length += bytesRead;
            }
            if (length > FILE_LIMIT) throw new KeyStoreError();
            let keys;
            try {
                keys = JSON.parse(buffer.subarray(0, length).toString("utf8"));
                if (!keys || typeof keys !== "object" || Array.isArray(keys)) throw new Error();
                for (const [provider, key] of Object.entries(keys)) {
                    validateProvider(provider);
                    validateApiKey(key);
                }
            } catch {
                throw new KeyStoreError("Local API key storage is invalid. Remove the file and save your keys again.");
            }
            return keys;
        } finally {
            await handle?.close();
        }
    }

    async function read() {
        if (!await prepareDirectory()) return {};
        const keys = await readKeys(filePath);
        if (keys !== null || legacyFilePath === null) return keys ?? {};

        if (await readKeys(legacyFilePath) !== null) {
            // Use the current file if another instance migrated while we
            // validated the legacy file. The same-directory rename is atomic.
            const currentKeys = await readKeys(filePath);
            if (currentKeys !== null) return currentKeys;
            try {
                await rename(legacyFilePath, filePath);
            } catch (error) {
                if (error.code !== "ENOENT") throw error;
            }
        }
        return (await readKeys(filePath)) ?? {};
    }

    async function write(keys) {
        await prepareDirectory(true);
        const temporary = join(directory, `.ai-integration-keys.${randomBytes(12).toString("hex")}.tmp`);
        let handle;
        try {
            handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0), 0o600);
            await handle.writeFile(JSON.stringify(keys) + "\n", "utf8");
            await handle.sync();
            await handle.close();
            handle = undefined;
            await rename(temporary, filePath);
        } finally {
            await handle?.close();
            await unlink(temporary).catch(error => { if (error.code !== "ENOENT") throw error; });
        }
    }

    return {
        status: () => serialized(filePath, async () => flags(await read())),
        get(provider) {
            validateProvider(provider);
            return serialized(filePath, async () => (await read())[provider]);
        },
        set(provider, apiKey) {
            validateProvider(provider);
            validateApiKey(apiKey);
            return serialized(filePath, async () => {
                const keys = await read();
                keys[provider] = apiKey;
                await write(keys);
                return flags(keys);
            });
        },
        remove(provider) {
            validateProvider(provider);
            return serialized(filePath, async () => {
                const keys = await read();
                if (!Object.hasOwn(keys, provider)) return flags(keys);
                delete keys[provider];
                await write(keys);
                return flags(keys);
            });
        },
    };
}
