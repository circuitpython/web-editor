import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, request as httpRequest } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createAiIntegrationMiddleware } from "../dev-endpoint.js";
import { createKeyStore } from "../key-store.js";
import { defaultModelEntry, PROVIDER_MODELS } from "../providers.js";

async function listen(t, generate, listModels, {browserKeys = false} = {}) {
    const temporary = await mkdtemp(join(tmpdir(), "ai-integration-endpoint-"));
    const keyStore = createKeyStore({filePath: join(temporary, "private", "keys.json")});
    const middleware = createAiIntegrationMiddleware({generate, listModels, keyStore, browserKeys});
    const server = createServer((request, response) => middleware(request, response, () => {
        response.writeHead(404).end();
    }));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(async () => {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        await rm(temporary, {recursive: true, force: true});
    });
    const origin = `http://127.0.0.1:${server.address().port}`;
    const request = (path, method, body, headers = {}) => fetch(origin + path, {
        method,
        headers: { Origin: origin, "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
    });
    return {request, keyStore, origin};
}

test("browser-key preview requires request keys and uses the hosted model response", async t => {
    const apiKey = "synthetic-browser-key";
    const provider = "ollama";
    const input = {provider, prompt: "Print hi.", source: ""};
    const models = [defaultModelEntry(provider)];
    const generate = t.mock.fn(async received => {
        assert.deepEqual(received, {...input, apiKey});
        return {source: 'print("hi")\n'};
    });
    const listModels = t.mock.fn(async received => {
        assert.deepEqual(received, {provider, apiKey});
        return models;
    });
    const {request, keyStore} = await listen(t, generate, listModels, {browserKeys: true});
    const storedKey = "synthetic-file-key";
    await keyStore.set(provider, storedKey);
    const auth = {Authorization: `Bearer ${apiKey}`};

    assert.equal((await request("/ai-integration/keys", "PUT", {provider, apiKey})).status, 404);
    assert.equal((await request("/ai-integration", "POST", input)).status, 401);
    assert.equal((await request("/ai-integration/models", "POST", {provider}, {...auth, Origin: "https://example.com"})).status, 403);
    assert.deepEqual(await (await request("/ai-integration/models", "POST", {provider}, auth)).json(), {models});
    assert.deepEqual(await (await request("/ai-integration", "POST", input, auth)).json(), {source: 'print("hi")\n'});
    assert.equal(listModels.mock.callCount(), 1);
    assert.equal(generate.mock.callCount(), 1);
    assert.equal(await keyStore.get(provider), storedKey);
});

test("local Ollama generation resolves the saved key without a browser key", async t => {
    const input = {provider: "ollama", prompt: "Print hi.", source: ""};
    const key = "synthetic-saved-key";
    const generate = t.mock.fn(async (received, { signal }) => {
        assert.deepEqual(received, {...input, apiKey: key});
        assert.equal(signal.aborted, false);
        return { source: 'print("hi")\n' };
    });
    const {request, keyStore} = await listen(t, generate);
    assert.equal((await request("/ai-integration", "POST", input)).status, 400, "a provider key is required");
    await keyStore.set("ollama", key);
    assert.equal((await request("/ai-integration", "POST", input, {Origin: "https://example.com"})).status, 403);
    assert.equal(generate.mock.callCount(), 0);
    assert.deepEqual(await (await request("/ai-integration", "POST", input)).json(), {source: 'print("hi")\n'});
    assert.equal(generate.mock.callCount(), 1);
    assert.equal((await request("/ai-integration", "POST", {...input, apiKey: "browser-key"})).status, 400);
});

test("key endpoints return only presence flags and save, replace and remove independently", async t => {
    const {request} = await listen(t, () => assert.fail("key operations must not generate"));
    const status = async (method, body, expected) => {
        const response = await request("/ai-integration/keys", method, body);
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), expected);
    };
    await status("POST", {}, {openai: false, anthropic: false, ollama: false});
    await status("PUT", {provider: "openai", apiKey: "synthetic-first"}, {openai: true, anthropic: false, ollama: false});
    await status("PUT", {provider: "openai", apiKey: "synthetic-replacement"}, {openai: true, anthropic: false, ollama: false});
    await status("PUT", {provider: "anthropic", apiKey: "synthetic-other-provider"}, {openai: true, anthropic: true, ollama: false});
    await status("PUT", {provider: "ollama", apiKey: "synthetic-ollama"}, {openai: true, anthropic: true, ollama: true});
    await status("DELETE", {provider: "openai"}, {openai: false, anthropic: true, ollama: true});
    await status("DELETE", {provider: "ollama"}, {openai: false, anthropic: true, ollama: false});
    await status("POST", {}, {openai: false, anthropic: true, ollama: false});
});

test("model discovery uses saved provider keys, skips absent keys and preserves successful empty lists", async t => {
    const catalogs = {
        openai: [],
        anthropic: [{id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5"}],
        ollama: [defaultModelEntry("ollama")],
    };
    const listModels = t.mock.fn(async ({provider, apiKey}, {signal}) => {
        assert.equal(signal.aborted, false);
        assert.equal(apiKey, "synthetic-" + provider);
        return catalogs[provider];
    });
    const {request, keyStore} = await listen(t, () => assert.fail("listing must not generate"), listModels);
    assert.deepEqual(await (await request("/ai-integration/models", "POST", {})).json(), {openai: null, anthropic: null, ollama: null});
    assert.equal(listModels.mock.callCount(), 0);
    await keyStore.set("openai", "synthetic-openai");
    assert.deepEqual(await (await request("/ai-integration/models", "POST", {})).json(), {openai: {models: []}, anthropic: null, ollama: null});
    await keyStore.set("anthropic", "synthetic-anthropic");
    await keyStore.set("ollama", "synthetic-ollama");
    assert.deepEqual(await (await request("/ai-integration/models", "POST", {})).json(), {
        openai: {models: catalogs.openai}, anthropic: {models: catalogs.anthropic}, ollama: {models: catalogs.ollama},
    });
});

test("a failed provider listing falls back independently without echoing its key or raw error", async t => {
    const privateText = "synthetic-openai-private-error";
    const listModels = async ({provider}) => {
        if (provider !== "anthropic") throw new Error(privateText);
        return [{id: "claude-opus-5-5", label: "Claude Opus 5.5"}];
    };
    const {request, keyStore} = await listen(t, undefined, listModels);
    await keyStore.set("openai", privateText);
    await keyStore.set("anthropic", "synthetic-anthropic");
    await keyStore.set("ollama", "synthetic-ollama");
    const response = await request("/ai-integration/models", "POST", {});
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.deepEqual(result.openai.models, [{id: PROVIDER_MODELS.openai, label: "GPT-6.2 Sol", family: "GPT",
        efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "low"}]);
    assert.equal(typeof result.openai.error, "string");
    assert.deepEqual(result.anthropic, {models: [{id: "claude-opus-5-5", label: "Claude Opus 5.5"}]});
    assert.deepEqual(result.ollama, {
        models: [defaultModelEntry("ollama")],
        error: "Could not load available models. Showing the default model.",
    });
    assert.ok(!JSON.stringify(result).includes(privateText));
});

test("Claude listing failures retain only verified default family and effort metadata", async t => {
    const {request, keyStore} = await listen(t, undefined, async () => {throw new Error("upstream private details");});
    await keyStore.set("anthropic", "synthetic-anthropic");
    const result = await (await request("/ai-integration/models", "POST", {})).json();
    assert.equal(result.openai, null);
    assert.deepEqual(result.anthropic.models, [{id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5",
        family: "Claude Sonnet", efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "high"}]);
    assert.equal(typeof result.anthropic.error, "string");
    assert.ok(!JSON.stringify(result).includes("private details"));
});

test("model discovery retains exact-origin, method, JSON and field protections", async t => {
    const listModels = () => assert.fail("invalid discovery must not fetch providers");
    const {request} = await listen(t, undefined, listModels);
    assert.equal((await request("/ai-integration/models", "POST", {}, {Origin: "null"})).status, 403);
    assert.equal((await request("/ai-integration/models", "POST", {}, {"Content-Type": "text/plain"})).status, 415);
    assert.equal((await request("/ai-integration/models?provider=openai", "POST", {})).status, 400);
    assert.equal((await request("/ai-integration/models", "PUT", {})).status, 405);
    assert.equal((await request("/ai-integration/models", "POST", {provider: "openai"})).status, 400);
    assert.equal((await request("/ai-integration/models", "POST", {apiKey: "browser-key"})).status, 400);
});

test("local generation forwards open tabs and rejects a second source mode", async t => {
    const files = [{id: "1", path: "/code.py", source: "import helpers"}, {id: "2", path: "/helpers.py", source: ""}];
    const input = {provider: "openai", prompt: "Update open tabs", files};
    const edits = {edits: [{id: "2", source: "value = 1"}]};
    const key = "local-test-key";
    const summary = "Set the value in helpers.py.";
    const generate = t.mock.fn(async generation => {
        return generation.includeSummary ? {...edits, summary} : edits;
    });
    const {request, keyStore} = await listen(t, generate);
    await keyStore.set("openai", key);
    const valid = await request("/ai-integration", "POST", input);
    assert.equal(valid.status, 200);
    assert.deepEqual(await valid.json(), edits);
    assert.equal((await request("/ai-integration", "POST", {...input, source: ""})).status, 400);
    const optedIn = await request("/ai-integration", "POST", {...input, includeSummary: true});
    assert.equal(optedIn.status, 200);
    assert.deepEqual(await optedIn.json(), {...edits, summary});
    assert.equal((await request("/ai-integration", "POST", {...input, includeSummary: "true"})).status, 400);
    assert.deepEqual(generate.mock.calls.map(call => call.arguments[0]), [
        {...input, apiKey: key}, {...input, includeSummary: true, apiKey: key},
    ]);
});

test("local generation resolves the saved key for a traceback", async t => {
    const input = {provider: "openai", prompt: "Explain this error", traceback: "NameError: sensor\r\n"};
    const explanation = {explanation: "The sensor name was used before it was defined."};
    const key = "local-test-key";
    const generate = t.mock.fn(async generation => {
        assert.deepEqual(generation, {...input, apiKey: key});
        return explanation;
    });
    const {request, keyStore} = await listen(t, generate);
    await keyStore.set("openai", key);
    const valid = await request("/ai-integration", "POST", input);
    assert.equal(valid.status, 200);
    assert.deepEqual(await valid.json(), explanation);
    assert.equal((await request("/ai-integration", "POST", {...input, source: ""})).status, 400);
    assert.equal(generate.mock.callCount(), 1);
});

test("generation forwards an optional validated model without accepting a provider URL", async t => {
    const generate = t.mock.fn(async (value) => ({source: value.model}));
    const {request, keyStore} = await listen(t, generate);
    await keyStore.set("openai", "synthetic-openai");
    await keyStore.set("anthropic", "synthetic-anthropic");
    const input = {provider: "openai", prompt: "Print hi", source: "", model: "gpt-6-luna"};
    assert.deepEqual(await (await request("/ai-integration", "POST", input)).json(), {source: "gpt-6-luna"});
    assert.equal(generate.mock.calls[0].arguments[0].model, "gpt-6-luna");
    assert.equal((await request("/ai-integration", "POST", {...input, model: "claude-sonnet-5-5"})).status, 400);
    assert.equal((await request("/ai-integration", "POST", {...input, provider: "anthropic", model: "https://attacker.example"})).status, 400);
    assert.equal((await request("/ai-integration", "POST", {...input, model: null})).status, 400);
    assert.equal(generate.mock.callCount(), 1);
});

test("generation validates and forwards optional effort without changing omitted defaults", async t => {
    const generate = t.mock.fn(async (value) => ({source: value.effort ?? "provider default"}));
    const {request, keyStore} = await listen(t, generate);
    await keyStore.set("openai", "synthetic-openai");
    await keyStore.set("anthropic", "synthetic-anthropic");
    const input = {provider: "openai", prompt: "Print hi", source: "", model: "gpt-6-luna", effort: "none"};
    assert.deepEqual(await (await request("/ai-integration", "POST", input)).json(), {source: "none"});
    assert.equal(generate.mock.calls[0].arguments[0].effort, "none");
    assert.equal((await request("/ai-integration", "POST", {...input, model: "gpt-6.2-sol"})).status, 400);
    assert.equal((await request("/ai-integration", "POST", {...input, provider: "anthropic", model: "claude-opus-5-5"})).status, 400);
    assert.equal((await request("/ai-integration", "POST", {...input, effort: null})).status, 400);
    assert.deepEqual(await (await request("/ai-integration", "POST", {...input, provider: "anthropic", model: "claude-opus-5-5", effort: "max"})).json(), {source: "max"});
    assert.deepEqual(await (await request("/ai-integration", "POST", {provider: "anthropic", prompt: "Print hi", source: ""})).json(), {source: "provider default"});
    assert.equal(Object.hasOwn(generate.mock.calls.at(-1).arguments[0], "effort"), false);
    assert.equal(generate.mock.callCount(), 3);
});

test("all key methods enforce exact same-origin loopback Host, JSON and input fields", async t => {
    const {request, origin} = await listen(t);
    for (const [method, body] of [["POST", {}], ["PUT", {provider: "openai", apiKey: "test"}], ["DELETE", {provider: "openai"}]]) {
        assert.equal((await request("/ai-integration/keys", method, body, {Origin: "null"})).status, 403);
        assert.equal((await request("/ai-integration/keys", method, body, {"Content-Type": "text/plain"})).status, 415);
        assert.equal((await request("/ai-integration/keys?extra=1", method, body)).status, 400);
    }
    assert.equal((await request("/ai-integration/keys", "POST", {provider: "openai"})).status, 400);
    assert.equal((await request("/ai-integration/keys", "PUT", {provider: ["openai"], apiKey: "test"})).status, 400);
    assert.equal((await request("/ai-integration/keys", "PUT", {provider: "openai", apiKey: "has whitespace"})).status, 400);
    const deniedHost = await new Promise((resolve, reject) => {
        const request = httpRequest(origin + "/ai-integration/keys", {method: "POST", headers: {
            Host: "attacker.example", Origin: "http://attacker.example", "Content-Type": "application/json",
        }}, response => { response.resume(); response.on("end", () => resolve(response.statusCode)); });
        request.on("error", reject);
        request.end("{}");
    });
    assert.equal(deniedHost, 403);
});

test("large input is rejected and unexpected failures never echo saved credentials", async t => {
    const key = "test-key-that-must-not-appear-in-the-response";
    const generate = t.mock.fn(async () => { throw new Error(key); });
    const {request, keyStore} = await listen(t, generate);
    assert.equal((await request("/ai-integration", "POST", {source: "a".repeat(512 * 1024)})).status, 413);
    assert.equal(generate.mock.callCount(), 0);
    await keyStore.set("openai", key);
    const error = await request("/ai-integration", "POST", {provider: "openai", prompt: "test", source: ""});
    assert.equal(error.status, 500);
    assert.doesNotMatch(await error.text(), /must-not-appear/);
});
