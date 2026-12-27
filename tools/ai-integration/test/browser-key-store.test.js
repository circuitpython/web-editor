import test from "node:test";
import assert from "node:assert/strict";
import {createBrowserKeyStore} from "../../../js/common/ai-integration-key-store.js";

const vaultKey = "ai-integration-key-vault";
const openAiKey = "ai-integration-key-openai";
const claudeKey = "ai-integration-key-anthropic";
const passphrase = "fixture passphrase for browser keys";

function fixture(initial) {
    const values = new Map(initial);
    const storage = {
        getItem: key => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, value),
        removeItem: key => values.delete(key),
    };
    return {values, storage, open: () => createBrowserKeyStore({getStorage: () => storage})};
}

async function previewVaultV1(keys) {
    const encoder = new TextEncoder();
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const material = await crypto.subtle.importKey("raw", encoder.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
    const key = await crypto.subtle.deriveKey({name: "PBKDF2", salt, iterations: 600_000, hash: "SHA-256"},
        material, {name: "AES-GCM", length: 256}, false, ["encrypt"]);
    const ciphertext = await crypto.subtle.encrypt({
        name: "AES-GCM", iv, additionalData: encoder.encode("CircuitPython Web Editor API keys v1"),
    }, key, encoder.encode(JSON.stringify(keys)));
    const base64 = bytes => Buffer.from(bytes).toString("base64");
    return JSON.stringify({version: 1, salt: base64(salt), iv: base64(iv), ciphertext: base64(ciphertext)});
}

test("protection migrates existing keys and a fresh editor must unlock them", async () => {
    const {values, open} = fixture([[openAiKey, "test-openai-key"], [claudeKey, "test-claude-key"]]);
    const editor = open();
    const otherTab = open();
    assert.deepEqual(await editor.status(), {
        openai: true, anthropic: true, ollama: false, protection: "off",
    });

    assert.deepEqual(await editor.protect(passphrase), {
        openai: true, anthropic: true, ollama: false, protection: "unlocked",
    });
    assert.deepEqual([...values.keys()], [vaultKey]);
    assert.doesNotMatch(values.get(vaultKey), /test-(openai|claude)-key|fixture passphrase/);

    const reloaded = open();
    assert.deepEqual(await reloaded.status(), {
        openai: true, anthropic: true, ollama: false, protection: "locked",
    });
    await assert.rejects(reloaded.get("openai"), /lock/i);
    await assert.rejects(otherTab.set("openai", "test-other-tab-key"), /lock/i);
    assert.equal(values.has(openAiKey), false);

    await assert.rejects(reloaded.unlock("different fixture passphrase"));
    assert.equal((await reloaded.status()).protection, "locked");
    await reloaded.unlock(passphrase);
    assert.equal(await reloaded.get("openai"), "test-openai-key");
    assert.equal(await reloaded.get("anthropic"), "test-claude-key");
    assert.equal(await reloaded.get("ollama"), null);
});

test("unlock clears plaintext left behind by interrupted protection setup", async () => {
    const {values, storage, open} = fixture([[openAiKey, "test-openai-key"], [claudeKey, "test-claude-key"]]);
    const removeItem = storage.removeItem;
    storage.removeItem = name => {
        if (name === claudeKey) throw new Error("Interrupted legacy key cleanup");
        removeItem(name);
    };
    await assert.rejects(open().protect(passphrase), /Interrupted legacy key cleanup/);
    storage.removeItem = removeItem;
    assert.equal(values.has(vaultKey), true);
    assert.equal(values.has(openAiKey), false);
    assert.equal(values.has(claudeKey), true);

    const reloaded = open();
    await assert.rejects(reloaded.unlock("different fixture passphrase"), /Incorrect passphrase/);
    assert.equal((await reloaded.status()).protection, "locked");
    assert.equal(values.has(claudeKey), true);

    assert.equal((await reloaded.unlock(passphrase)).protection, "unlocked");
    assert.deepEqual([...values.keys()], [vaultKey]);
    assert.equal(await reloaded.get("openai"), "test-openai-key");
    assert.equal(await reloaded.get("anthropic"), "test-claude-key");
});

test("unlock authenticates the visible provider IDs in the vault header", async () => {
    const {values, open} = fixture([[openAiKey, "test-openai-key"], [claudeKey, "test-claude-key"]]);
    const editor = open();
    await editor.protect(passphrase);
    const record = JSON.parse(values.get(vaultKey));
    assert.deepEqual(record.providerIds, ["openai", "anthropic"]);
    record.providerIds.reverse();
    values.set(vaultKey, JSON.stringify(record));
    await assert.rejects(open().unlock(passphrase), /damaged saved keys/);

    record.providerIds = ["openai", "openai"];
    values.set(vaultKey, JSON.stringify(record));
    assert.deepEqual(await open().status(), {
        openai: false, anthropic: false, ollama: false, protection: "locked", presenceUnknown: true,
    });
});

test("unlock preserves keys from a v1 preview and adds provider presence when storage allows it", async () => {
    const previous = await previewVaultV1({openai: "test-preview-key"});
    const {values, storage, open} = fixture([[vaultKey, previous]]);
    const editor = open();
    assert.deepEqual(await editor.status(), {
        openai: false, anthropic: false, ollama: false, protection: "locked", presenceUnknown: true,
    });

    const setItem = storage.setItem;
    storage.setItem = () => { throw new Error("Storage quota exceeded"); };
    assert.equal((await editor.unlock(passphrase)).openai, true);
    assert.equal(await editor.get("openai"), "test-preview-key");
    assert.equal(values.get(vaultKey), previous);

    storage.setItem = setItem;
    await editor.lock();
    assert.equal((await editor.unlock(passphrase)).openai, true);
    assert.deepEqual(await open().status(), {
        openai: true, anthropic: false, ollama: false, protection: "locked",
    });
    assert.doesNotMatch(values.get(vaultKey), /test-preview-key/);
});

test("saved key edits stay encrypted and locking blocks further reads and edits", async () => {
    const {values, open} = fixture([[openAiKey, "test-before-replacement"], [claudeKey, "test-before-removal"]]);
    const editor = open();
    const minimumPassphrase = "vault-8!";
    await assert.rejects(editor.protect(minimumPassphrase.slice(1)), /8–256/);
    await editor.protect(minimumPassphrase);
    const original = values.get(vaultKey);

    assert.equal((await editor.set("openai", "test-after-replacement")).openai, true);
    assert.equal((await editor.remove("anthropic")).anthropic, false);
    assert.equal((await editor.set("ollama", "test-after-adding-provider")).ollama, true);
    assert.deepEqual([...values.keys()], [vaultKey]);
    assert.notEqual(values.get(vaultKey), original);
    assert.doesNotMatch(values.get(vaultKey), /test-(before|after)-/);
    assert.deepEqual(await editor.lock(), {
        openai: true, anthropic: false, ollama: true, protection: "locked",
    });
    await assert.rejects(editor.get("openai"), /lock/i);
    await assert.rejects(editor.remove("openai"), /lock/i);
    assert.equal((await editor.status()).protection, "locked");

    await editor.unlock(minimumPassphrase);
    assert.equal(await editor.get("openai"), "test-after-replacement");
    assert.equal(await editor.get("anthropic"), null);
    assert.equal(await editor.get("ollama"), "test-after-adding-provider");
});

test("turning off protection restores saved keys to the existing browser store", async () => {
    const {values, open} = fixture([[openAiKey, "test-openai-key"]]);
    const editor = open();
    await editor.protect(passphrase);
    await editor.set("anthropic", "test-claude-key");
    await editor.lock();
    await assert.rejects(editor.disable(), /lock/i);

    await editor.unlock(passphrase);
    assert.deepEqual(await editor.disable(), {
        openai: true, anthropic: true, ollama: false, protection: "off",
    });
    assert.equal(values.has(vaultKey), false);
    assert.equal(values.get(openAiKey), "test-openai-key");
    assert.equal(await open().get("anthropic"), "test-claude-key");
});

test("a failed vault write leaves the original saved keys available", async () => {
    const {values, storage, open} = fixture([[openAiKey, "test-openai-key"]]);
    const editor = open();
    const setItem = storage.setItem;
    storage.setItem = (key, value) => {
        if (key === vaultKey) throw new Error("Storage quota exceeded");
        setItem(key, value);
    };

    await assert.rejects(editor.protect(passphrase));
    assert.equal(values.has(vaultKey), false);
    assert.equal((await editor.status()).protection, "off");
    assert.equal(await editor.get("openai"), "test-openai-key");
});
