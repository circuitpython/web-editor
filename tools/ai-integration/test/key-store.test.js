import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, stat, chmod, symlink, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createKeyStore, defaultKeyStorePath, KeyStoreError } from "../key-store.js";

async function fixture(t, filename = "keys.json") {
    const temporary = await mkdtemp(join(tmpdir(), "ai-integration-store-"));
    t.after(() => rm(temporary, {recursive: true, force: true}));
    const filePath = join(temporary, "private", filename);
    return {temporary, filePath, store: createKeyStore({filePath})};
}

test("first access migrates existing providers and Ollama has independent storage", async t => {
    const filename = basename(defaultKeyStorePath());
    assert.equal(filename, "ai-integration-keys.json");
    const {store, filePath} = await fixture(t, filename);
    const legacyPath = join(dirname(filePath), "ask-ai-keys.json");
    const legacy = createKeyStore({filePath: legacyPath});
    await legacy.set("openai", "legacy-openai-key");
    await legacy.set("anthropic", "legacy-anthropic-key");

    const reopened = createKeyStore({filePath});
    const [flags, claudeKey] = await Promise.all([store.status(), reopened.get("anthropic")]);
    assert.deepEqual(flags, {openai: true, anthropic: true, ollama: false});
    assert.equal(claudeKey, "legacy-anthropic-key");
    assert.equal(await reopened.get("openai"), "legacy-openai-key");
    assert.deepEqual(await store.set("ollama", "synthetic-ollama-key"), {openai: true, anthropic: true, ollama: true});
    assert.equal(await reopened.get("ollama"), "synthetic-ollama-key");
    await reopened.set("ollama", "replacement-ollama-key");
    assert.equal(await store.get("ollama"), "replacement-ollama-key");
    assert.deepEqual(await reopened.remove("ollama"), {openai: true, anthropic: true, ollama: false});
    assert.equal(await store.get("ollama"), undefined);
    assert.equal(await store.get("openai"), "legacy-openai-key");
    assert.equal(await store.get("anthropic"), "legacy-anthropic-key");
    await assert.rejects(stat(legacyPath), {code: "ENOENT"});
    if (process.platform !== "win32") {
        assert.equal((await stat(filePath)).mode & 0o777, 0o600);
    }
});

test("an existing new key file takes precedence over the legacy file", async t => {
    const {store, filePath} = await fixture(t, "ai-integration-keys.json");
    const legacyPath = join(dirname(filePath), "ask-ai-keys.json");
    const legacy = createKeyStore({filePath: legacyPath});
    await store.set("openai", "current-key");
    await legacy.set("openai", "legacy-key");
    assert.equal(await store.get("openai"), "current-key");
    assert.equal(await legacy.get("openai"), "legacy-key");

    await store.remove("openai");
    assert.deepEqual(await createKeyStore({filePath}).status(), {openai: false, anthropic: false, ollama: false});
    await writeFile(filePath, "invalid data");
    await assert.rejects(store.status(), KeyStoreError);
});

test("malformed legacy data stays in place and is refused", async t => {
    const {store, filePath} = await fixture(t, "ai-integration-keys.json");
    const legacyPath = join(dirname(filePath), "ask-ai-keys.json");
    await createKeyStore({filePath: legacyPath}).set("openai", "legacy-key");
    const malformed = '{"openai":123}';
    await writeFile(legacyPath, malformed);

    await assert.rejects(store.status(), error => error instanceof KeyStoreError && !error.message.includes(malformed));
    assert.equal(await readFile(legacyPath, "utf8"), malformed);
    await assert.rejects(stat(filePath), {code: "ENOENT"});

    await writeFile(legacyPath, '{"openai":"legacy-key"}');
    assert.equal(await store.get("openai"), "legacy-key");
    await assert.rejects(stat(legacyPath), {code: "ENOENT"});
});

test("insecure or symlinked legacy files are refused during migration", {skip: process.platform === "win32"}, async t => {
    const {store, filePath, temporary} = await fixture(t, "ai-integration-keys.json");
    const legacyPath = join(dirname(filePath), "ask-ai-keys.json");
    await createKeyStore({filePath: legacyPath}).set("openai", "legacy-key");
    await chmod(legacyPath, 0o644);
    await assert.rejects(store.status(), KeyStoreError);
    await assert.rejects(stat(filePath), {code: "ENOENT"});

    await rm(legacyPath);
    const target = join(temporary, "target.json");
    await writeFile(target, '{"openai":"synthetic"}', {mode: 0o600});
    await symlink(target, legacyPath);
    await assert.rejects(store.status(), KeyStoreError);
    assert.equal(await readFile(target, "utf8"), '{"openai":"synthetic"}');
    await assert.rejects(stat(filePath), {code: "ENOENT"});
});

test("saved keys survive fresh store instances with independent provider replacement and removal", async t => {
    const {store, filePath} = await fixture(t);
    assert.deepEqual(await store.status(), {openai: false, anthropic: false, ollama: false});
    await assert.rejects(stat(dirname(filePath)), {code: "ENOENT"}, "status alone must not create credential storage");
    assert.deepEqual(await store.set("openai", "fake-openai-key"), {openai: true, anthropic: false, ollama: false});
    const reopened = createKeyStore({filePath});
    assert.equal(await reopened.get("openai"), "fake-openai-key");
    await reopened.set("anthropic", "fake-anthropic-key");
    await store.set("openai", "replacement-key");
    assert.equal(await reopened.get("openai"), "replacement-key");
    assert.deepEqual(await store.remove("openai"), {openai: false, anthropic: true, ollama: false});
    assert.equal(await reopened.get("openai"), undefined);
    assert.equal(await reopened.get("anthropic"), "fake-anthropic-key");
    assert.deepEqual(await reopened.remove("anthropic"), {openai: false, anthropic: false, ollama: false});
});

test("writes from separate store instances are serialized without losing a provider", async t => {
    const {store, filePath} = await fixture(t);
    const other = createKeyStore({filePath});
    await Promise.all([store.set("openai", "first-key"), other.set("anthropic", "second-key")]);
    assert.deepEqual(await other.status(), {openai: true, anthropic: true, ollama: false});
});

test("key storage stays outside responses and uses private POSIX permissions", async t => {
    const {store, filePath} = await fixture(t);
    const flags = await store.set("openai", "private-synthetic-key");
    assert.equal(JSON.stringify(flags).includes("private-synthetic-key"), false);
    assert.deepEqual(Object.keys(flags), ["openai", "anthropic", "ollama"]);
    assert.equal(JSON.parse(await readFile(filePath, "utf8")).openai, "private-synthetic-key");
    if (process.platform !== "win32") {
        assert.equal((await stat(dirname(filePath))).mode & 0o777, 0o700);
        assert.equal((await stat(filePath)).mode & 0o777, 0o600);
    }
});

test("insecure files and symbolic-link files/directories are refused", {skip: process.platform === "win32"}, async t => {
    const {store, filePath, temporary} = await fixture(t);
    await store.set("openai", "synthetic");
    await chmod(filePath, 0o644);
    await assert.rejects(store.get("openai"), KeyStoreError);
    await assert.rejects(store.set("openai", "replacement"), KeyStoreError);
    await chmod(filePath, 0o600);
    await chmod(dirname(filePath), 0o755);
    await assert.rejects(store.status(), KeyStoreError);
    await chmod(dirname(filePath), 0o700);
    await rm(filePath);
    const target = join(temporary, "target.json");
    await writeFile(target, '{"openai":"target-secret"}', {mode: 0o600});
    await symlink(target, filePath);
    await assert.rejects(store.get("openai"), KeyStoreError);
    await assert.rejects(store.set("openai", "replacement"), KeyStoreError);
    assert.equal(await readFile(target, "utf8"), '{"openai":"target-secret"}');
    const linkedDirectory = join(temporary, "linked-directory");
    await symlink(dirname(filePath), linkedDirectory);
    await assert.rejects(createKeyStore({filePath: join(linkedDirectory, "other.json")}).status(), KeyStoreError);
});

test("malformed or oversized local data fails closed without echoing saved content", async t => {
    const {store, filePath} = await fixture(t);
    await store.set("openai", "synthetic-initial-key");
    for (const content of ['{"openai":1}', '{"unknown":"secret"}', "private malformed data", "x".repeat(4097)]) {
        await writeFile(filePath, content, {mode: 0o600});
        await assert.rejects(store.status(), error => error instanceof KeyStoreError && !error.message.includes(content));
    }
});
