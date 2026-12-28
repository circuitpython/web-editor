import {AI_PROVIDER_IDS as providers} from "./ai-providers.js";

export const MIN_PASSPHRASE_LENGTH = 8;
export const MAX_PASSPHRASE_LENGTH = 256;

const vaultSetting = "ai-integration-key-vault";
const keySetting = provider => `ai-integration-key-${provider}`;
const validKey = value => typeof value === "string" && /^[\x21-\x7e]{1,512}$/.test(value);
const encoder = new TextEncoder();
const legacyVaultContext = encoder.encode("CircuitPython Web Editor API keys v1");
const encode = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const decode = value => Uint8Array.from(atob(value), character => character.charCodeAt(0));

export class LockedApiKeysError extends Error {
    constructor() {
        super("Unlock your saved API keys to use AI.");
    }
}

function parseVault(raw) {
    try {
        if (!raw || raw.length > 4096) return null;
        const {version, salt, iv, ciphertext, providerIds} = JSON.parse(raw);
        if ((version !== 1 && version !== 2) || typeof salt !== "string" || typeof iv !== "string" || typeof ciphertext !== "string"
                || decode(salt).length !== 16 || decode(iv).length !== 12 || decode(ciphertext).length < 16) return null;
        if (version === 1) return {version, salt, iv, ciphertext};
        if (!Array.isArray(providerIds) || providerIds.length > providers.length
                || new Set(providerIds).size !== providerIds.length
                || !providerIds.every(provider => providers.includes(provider))) return null;
        return {version, salt, iv, ciphertext, providerIds};
    } catch {
        return null;
    }
}

async function deriveKey(passphrase, salt) {
    if (!globalThis.crypto?.subtle) throw new Error("Passphrase protection requires a secure browser page.");
    const material = await crypto.subtle.importKey("raw", encoder.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({name: "PBKDF2", salt, iterations: 600_000, hash: "SHA-256"},
        material, {name: "AES-GCM", length: 256}, false, ["encrypt", "decrypt"]);
}

function vaultContext(record) {
    return record.version === 1 ? legacyVaultContext
        : encoder.encode(JSON.stringify(["CircuitPython Web Editor API keys v2", record.providerIds]));
}

async function encryptVault(keys, {salt, key}) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    // Provider IDs let Settings show presence while locked. Authenticate them
    // as well when the passphrase is entered and the key values are decrypted.
    const record = {version: 2, salt, iv: encode(iv), providerIds: providers.filter(provider => Object.hasOwn(keys, provider))};
    const ciphertext = await crypto.subtle.encrypt({name: "AES-GCM", iv, additionalData: vaultContext(record)},
        key, encoder.encode(JSON.stringify(keys)));
    return JSON.stringify({...record, ciphertext: encode(ciphertext)});
}

async function decryptVault(record, key) {
    const cleartext = await crypto.subtle.decrypt({
        name: "AES-GCM", iv: decode(record.iv), additionalData: vaultContext(record),
    }, key, decode(record.ciphertext));
    const keys = JSON.parse(new TextDecoder().decode(cleartext));
    if (!keys || Array.isArray(keys) || typeof keys !== "object"
            || !Object.entries(keys).every(([provider, value]) => providers.includes(provider) && validKey(value))) {
        throw new Error("Invalid saved API keys.");
    }
    if (record.version === 2 && (record.providerIds.length !== Object.keys(keys).length
            || !record.providerIds.every(provider => Object.hasOwn(keys, provider)))) {
        throw new Error("Invalid saved API keys.");
    }
    return keys;
}

function legacyKeys(storage) {
    return Object.fromEntries(providers.flatMap(provider => {
        const value = storage.getItem(keySetting(provider));
        return validKey(value) ? [[provider, value]] : [];
    }));
}

function clearLegacyKeys(storage) {
    for (const provider of providers) storage.removeItem(keySetting(provider));
}

function status(protection, keys = {}) {
    return {...Object.fromEntries(providers.map(provider => [provider, Object.hasOwn(keys, provider)])), protection};
}

function lockedStatus(record) {
    if (record?.version !== 2) return {...status("locked"), presenceUnknown: true};
    return status("locked", Object.fromEntries(record.providerIds.map(provider => [provider, true])));
}

export function createBrowserKeyStore({getStorage = () => window.localStorage} = {}) {
    let unlocked = null;
    let lockVersion = 0;

    function state() {
        const storage = getStorage();
        const raw = storage.getItem(vaultSetting);
        const record = parseVault(raw);
        if (unlocked?.salt !== record?.salt) unlocked = null;
        return {storage, raw, record, session: unlocked};
    }

    function assertCurrent({storage, raw}, signal) {
        signal?.throwIfAborted();
        if (storage.getItem(vaultSetting) !== raw) throw new Error("Saved API keys changed in another tab. Try again.");
    }

    async function read(current, signal) {
        if (current.raw === null) return legacyKeys(current.storage);
        if (!current.session) throw new LockedApiKeysError();
        const keys = await decryptVault(current.record, current.session.key);
        if (unlocked !== current.session) throw new LockedApiKeysError();
        assertCurrent(current, signal);
        return keys;
    }

    function exclusive(operation, signal) {
        const locks = globalThis.navigator?.locks;
        return locks ? locks.request(vaultSetting, signal ? {signal} : {}, operation) : operation();
    }

    function writeKey(provider, apiKey, signal) {
        return exclusive(async () => {
            if (!providers.includes(provider)) throw new Error("Choose an AI provider.");
            const current = state();
            const {storage, raw, session} = current;
            const keys = await read(current, signal);
            assertCurrent(current, signal);
            if (apiKey === null) delete keys[provider];
            else keys[provider] = apiKey;

            if (raw === null) {
                if (apiKey === null) storage.removeItem(keySetting(provider));
                else storage.setItem(keySetting(provider), apiKey);
                return status("off", keys);
            }
            const encrypted = await encryptVault(keys, session);
            if (unlocked !== session) throw new LockedApiKeysError();
            assertCurrent(current, signal);
            storage.setItem(vaultSetting, encrypted);
            return status("unlocked", keys);
        }, signal);
    }

    return {
        async status(signal) {
            signal?.throwIfAborted();
            const current = state();
            if (current.raw === null) return status("off", legacyKeys(current.storage));
            if (!current.session) return lockedStatus(current.record);
            return status("unlocked", await read(current, signal));
        },

        async get(provider, signal) {
            if (!providers.includes(provider)) throw new Error("Choose an AI provider.");
            signal?.throwIfAborted();
            return (await read(state(), signal))[provider] ?? null;
        },

        async set(provider, apiKey, signal) {
            if (!validKey(apiKey)) throw new Error("Enter an API key of 1–512 printable characters without spaces.");
            return writeKey(provider, apiKey, signal);
        },

        remove(provider, signal) {
            return writeKey(provider, null, signal);
        },

        protect(passphrase, signal) {
            const version = lockVersion;
            return exclusive(async () => {
                if (typeof passphrase !== "string" || passphrase.length < MIN_PASSPHRASE_LENGTH
                        || passphrase.length > MAX_PASSPHRASE_LENGTH || !passphrase.trim()) {
                    throw new Error(`Use a passphrase of ${MIN_PASSPHRASE_LENGTH}–${MAX_PASSPHRASE_LENGTH} characters.`);
                }
                const current = state();
                if (current.raw !== null) throw new Error("Passphrase protection is already enabled.");
                if (!globalThis.crypto?.subtle) throw new Error("Passphrase protection requires a secure browser page.");
                const {storage} = current;
                const salt = crypto.getRandomValues(new Uint8Array(16));
                const session = {salt: encode(salt), key: await deriveKey(passphrase, salt)};
                const keys = legacyKeys(storage);
                const encrypted = await encryptVault(keys, session);
                if (lockVersion !== version) throw new LockedApiKeysError();
                assertCurrent(current, signal);
                if (JSON.stringify(legacyKeys(storage)) !== JSON.stringify(keys)) {
                    throw new Error("Saved API keys changed in another tab. Try again.");
                }
                // Commit the encrypted copy before removing the old keys, so a storage
                // failure cannot erase the only copy.
                storage.setItem(vaultSetting, encrypted);
                clearLegacyKeys(storage);
                unlocked = session;
                return status("unlocked", keys);
            }, signal);
        },

        unlock(passphrase, signal) {
            const version = lockVersion;
            return exclusive(async () => {
                const current = state();
                if (!current.record) throw new Error("Could not read the protected API keys.");
                if (typeof passphrase !== "string" || !passphrase || passphrase.length > MAX_PASSPHRASE_LENGTH) {
                    throw new Error("Enter your passphrase.");
                }
                const {salt} = current.record;
                const session = {salt, key: await deriveKey(passphrase, decode(salt))};
                let keys;
                try {
                    keys = await decryptVault(current.record, session.key);
                } catch {
                    throw new Error("Incorrect passphrase or damaged saved keys.");
                }
                const upgraded = current.record.version === 1 ? await encryptVault(keys, session) : null;
                if (lockVersion !== version) throw new LockedApiKeysError();
                assertCurrent(current, signal);
                if (upgraded) {
                    try {
                        current.storage.setItem(vaultSetting, upgraded);
                    } catch {
                        // The existing vault can still be used if storage cannot update its metadata.
                    }
                }
                // Finish removing plaintext if protection setup was interrupted after saving the vault.
                clearLegacyKeys(current.storage);
                unlocked = session;
                return status("unlocked", keys);
            }, signal);
        },

        lock(signal) {
            signal?.throwIfAborted();
            lockVersion++;
            unlocked = null;
            const {raw, record} = state();
            return raw === null ? status("off") : lockedStatus(record);
        },

        disable(signal) {
            return exclusive(async () => {
                const current = state();
                if (current.raw === null) return status("off", legacyKeys(current.storage));
                const keys = await read(current, signal);
                const {storage} = current;
                assertCurrent(current, signal);
                try {
                    clearLegacyKeys(storage);
                    for (const [provider, value] of Object.entries(keys)) storage.setItem(keySetting(provider), value);
                    storage.removeItem(vaultSetting);
                } catch (error) {
                    clearLegacyKeys(storage);
                    throw error;
                }
                unlocked = null;
                return status("off", keys);
            }, signal);
        },

        reset(signal) {
            return exclusive(() => {
                signal?.throwIfAborted();
                const {storage, raw} = state();
                if (raw === null) throw new Error("Passphrase protection is already off.");
                clearLegacyKeys(storage);
                storage.removeItem(vaultSetting);
                unlocked = null;
                return status("off");
            }, signal);
        },
    };
}
