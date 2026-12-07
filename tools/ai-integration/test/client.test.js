import test from "node:test";
import assert from "node:assert/strict";
import {createAiIntegrationClient} from "../../../js/common/ai-integration-client.js";

function fixture() {
    const values = new Map();
    const calls = [];
    const storage = {
        getItem: key => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, value),
        removeItem: key => values.delete(key),
    };
    const options = {
        getStorage: () => storage,
        fetchImpl: async (path, request) => {
            const body = JSON.parse(request.body);
            calls.push({path, ...request, body});
            return Response.json(path.endsWith("/models") ? {models: [{id: body.provider}]} : {source: null});
        },
    };
    return {client: createAiIntegrationClient(true, options), options, calls};
}

test("hosted key settings survive a fresh client and stay in browser storage", async t => {
    const {client, options, calls} = fixture();
    const logging = t.mock.method(console, "log", () => {});
    assert.deepEqual(await client.keys("POST", {}), {openai: false, anthropic: false});
    assert.deepEqual(await client.keys("PUT", {provider: "openai", apiKey: "synthetic-openai"}), {openai: true, anthropic: false});
    const reopened = createAiIntegrationClient(true, options);
    assert.deepEqual(await reopened.keys("POST", {}), {openai: true, anthropic: false});
    assert.throws(() => reopened.keys("PUT", {provider: "openai", apiKey: "bad\nkey"}), /printable characters/);
    assert.deepEqual(await reopened.keys("PUT", {provider: "openai", apiKey: "replacement"}), {openai: true, anthropic: false});
    assert.deepEqual(await reopened.keys("DELETE", {provider: "openai"}), {openai: false, anthropic: false});
    assert.deepEqual(calls, []);
    assert.equal(logging.mock.callCount(), 0);
});

test("hosted AI sends each key only with its provider's requests", async () => {
    const {client, calls} = fixture();
    assert.deepEqual(await client.models(), {openai: null, anthropic: null});
    assert.throws(() => client.generate({provider: "openai"}), /Save an API key/);
    assert.deepEqual(calls, []);

    await client.keys("PUT", {provider: "openai", apiKey: "synthetic-openai"});
    await client.keys("PUT", {provider: "anthropic", apiKey: "synthetic-claude"});
    assert.deepEqual(await client.models(), {
        openai: {models: [{id: "openai"}]},
        anthropic: {models: [{id: "anthropic"}]},
    });
    assert.deepEqual(calls.map(({path, method, headers, body}) => [path, method, headers.Authorization, body]), [
        ["/ai-integration/models", "POST", "Bearer synthetic-openai", {provider: "openai"}],
        ["/ai-integration/models", "POST", "Bearer synthetic-claude", {provider: "anthropic"}],
    ]);

    const prompt = {provider: "anthropic", prompt: "Edit", source: "print(1)"};
    const controller = new AbortController();
    await client.generate(prompt, controller.signal);
    assert.deepEqual(calls.at(-1), {
        path: "/ai-integration", method: "POST",
        headers: {"Content-Type": "application/json", Authorization: "Bearer synthetic-claude"},
        body: prompt, signal: controller.signal, credentials: "omit", cache: "no-store", redirect: "error",
    });
});

test("local AI keeps using the private-file key endpoint", async () => {
    const {options, calls} = fixture();
    const client = createAiIntegrationClient(false, {
        ...options, getStorage: () => assert.fail("Local mode should use the local server for keys"),
    });
    await client.keys("PUT", {provider: "openai", apiKey: "synthetic-local"});
    await client.models();
    await client.generate({provider: "openai", prompt: "Edit", source: ""});
    assert.deepEqual(calls.map(({path, method, body}) => [path, method, body]), [
        ["/ai-integration/keys", "PUT", {provider: "openai", apiKey: "synthetic-local"}],
        ["/ai-integration/models", "POST", {}],
        ["/ai-integration", "POST", {provider: "openai", prompt: "Edit", source: ""}],
    ]);
    assert.ok(calls.every(({headers}) => !headers.Authorization));
});

test("an unavailable browser store surfaces an error before making a request", async () => {
    const client = createAiIntegrationClient(true, {
        getStorage: () => { throw new Error("Storage unavailable"); },
        fetchImpl: () => assert.fail("No request should be made when browser storage fails"),
    });
    assert.throws(() => client.keys("POST", {}), /Storage unavailable/);
    await assert.rejects(client.models(), /Storage unavailable/);
});
