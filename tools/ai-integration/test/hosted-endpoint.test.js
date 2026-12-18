import test from "node:test";
import assert from "node:assert/strict";
import {createHostedAiHandler, HOSTED_AI_ORIGIN} from "../hosted-endpoint.js";
import {generateProgram, defaultModelEntry, ProviderError, PROGRAM_LIMIT, PROMPT_LIMIT} from "../providers.js";
import {onRequest as generationFunction} from "../../../functions/ai-integration.js";
import {onRequest as modelsFunction} from "../../../functions/ai-integration/models.js";

const KEY = "synthetic-private-key";
const INPUT = {provider: "openai", prompt: "Print hello", source: ""};
const encoder = new TextEncoder();
const json = value => new Response(JSON.stringify(value), {headers: {"Content-Type": "application/json"}});

function request(path = "/ai-integration", body = INPUT, options = {}) {
    const {url, headers, ...init} = options;
    return new Request(url || HOSTED_AI_ORIGIN + path, {
        method: "POST",
        body: JSON.stringify(body),
        ...init,
        headers: {Origin: HOSTED_AI_ORIGIN, Authorization: "Bearer " + KEY, "Content-Type": "application/json", ...headers},
    });
}

test("hosted generation forwards only this request's header key and preserves optional controls/actions", async () => {
    const calls = [];
    const handler = createHostedAiHandler({generate: async (input, options) => {
        calls.push(input);
        assert.equal(options.signal.aborted, false);
        assert.equal(typeof options.fetchImpl, "function");
        return {source: null, format: true, saveAs: "hello.py"};
    }});
    const response = await handler(request("/ai-integration", {...INPUT, model: "gpt-6-luna", effort: "none"}));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("access-control-allow-origin"), null);
    assert.deepEqual(await response.json(), {source: null, format: true, saveAs: "hello.py"});
    assert.deepEqual(calls[0], {...INPUT, model: "gpt-6-luna", effort: "none", apiKey: KEY});
    const ollamaInput = {...INPUT, provider: "ollama"};
    const secondKey = "second-request-key";
    const ollama = await handler(request("/ai-integration", ollamaInput, {headers: {Authorization: "Bearer " + secondKey}}));
    assert.equal(ollama.status, 200);
    assert.deepEqual(calls[1], {...ollamaInput, apiKey: secondKey});
    assert.equal((await handler(request("/ai-integration", {...ollamaInput, apiKey: KEY}))).status, 400);
    assert.equal(calls.length, 2);
});

test("HTTPS request URL and browser Origin must both be the exact beta origin", async () => {
    const handler = createHostedAiHandler({generate: () => assert.fail("invalid origins cannot generate")});
    for (const origin of ["https://code.circuitpython.org", "https://preview.pages.dev", "null", "https://code-beta.circuitpython.org.attacker.example"]) {
        const response = await handler(request("/ai-integration", INPUT, {headers: {Origin: origin}}));
        assert.equal(response.status, 403);
        assert.equal(response.headers.get("access-control-allow-origin"), null);
    }
    const missing = request();
    missing.headers.delete("Origin");
    assert.equal((await handler(missing)).status, 403);
    for (const origin of ["http://code-beta.circuitpython.org", "https://code.circuitpython.org", "https://preview.pages.dev", "https://code-beta.circuitpython.org:8443"]) {
        assert.equal((await handler(request("/ai-integration", INPUT, {url: origin + "/ai-integration"}))).status, 403);
    }
});

test("both hosted endpoints reject queries, wrong methods/content types and malformed credentials", async () => {
    const handler = createHostedAiHandler({generate: () => assert.fail(), listModels: () => assert.fail()});
    for (const path of ["/ai-integration", "/ai-integration/models"]) {
        const body = path.endsWith("models") ? {provider: "openai"} : INPUT;
        assert.equal((await handler(request(path + "?apiKey=never-a-url-key", body))).status, 400);
        assert.equal((await handler(request(path + "?", body))).status, 400);
        for (const method of ["GET", "OPTIONS"]) {
            const response = await handler(request(path, body, {method, body: undefined}));
            assert.equal(response.status, 405);
            assert.equal(response.headers.get("allow"), "POST");
            assert.equal(response.headers.get("access-control-allow-origin"), null);
        }
        assert.equal((await handler(request(path, body, {headers: {"Content-Type": "text/plain"}}))).status, 415);
        for (const authorization of ["", KEY, "Bearer " + "x".repeat(513), "Basic synthetic"]) {
            assert.equal((await handler(request(path, body, {headers: {Authorization: authorization}}))).status, 401);
        }
    }
    assert.equal((await handler(request("/ai-integration/keys", {}))).status, 404);
});

test("hosted body and input validation reject unsafe/oversized input before provider access", async () => {
    const handler = createHostedAiHandler({generate: () => assert.fail(), listModels: () => assert.fail()});
    for (const body of [null, [], {...INPUT, apiKey: KEY}, {...INPUT, url: "https://attacker.example"}, {...INPUT, provider: ["openai"]}, {...INPUT, model: "https://attacker.example"}, {...INPUT, effort: "ultra"}]) {
        assert.equal((await handler(request("/ai-integration", body))).status, 400);
    }
    assert.equal((await handler(request("/ai-integration", {...INPUT, source: "🙂".repeat(PROGRAM_LIMIT / 4 + 1)}))).status, 413);
    assert.equal((await handler(request("/ai-integration", {...INPUT, prompt: "é".repeat(PROMPT_LIMIT / 2 + 1)}))).status, 413);
    assert.equal((await handler(request("/ai-integration", INPUT, {body: "sensitive-invalid-json"}))).status, 400);
    assert.equal((await handler(request("/ai-integration", INPUT, {headers: {"Content-Length": String(512 * 1024 + 1)}}))).status, 413);
    let canceled = false;
    const body = new ReadableStream({start(controller) {controller.enqueue(encoder.encode("x".repeat(512 * 1024 + 1)));}, cancel() {canceled = true;}});
    assert.equal((await handler(request("/ai-integration", INPUT, {body, duplex: "half"}))).status, 413);
    assert.equal(canceled, true);
    for (const value of [{}, {provider: ["openai"]}, {provider: "openai", apiKey: KEY}]) {
        assert.equal((await handler(request("/ai-integration/models", value))).status, 400);
    }
});

test("hosted generation forwards open tabs and rejects a second source mode", async () => {
    const calls = [];
    const files = [{id: "1", path: "/code.py", source: "import helpers"}, {id: "2", path: "/helpers.py", source: ""}];
    const input = {provider: "openai", prompt: "Update open tabs", files};
    const edits = {edits: [{id: "2", source: "value = 1"}]};
    const summary = "Set the value in helpers.py.";
    const handler = createHostedAiHandler({generate: async generation => {
        calls.push(generation);
        return generation.includeSummary ? {...edits, summary} : edits;
    }});
    const valid = await handler(request("/ai-integration", input));
    assert.equal(valid.status, 200);
    assert.deepEqual(await valid.json(), edits);
    assert.equal((await handler(request("/ai-integration", {...input, source: ""}))).status, 400);
    const optedIn = await handler(request("/ai-integration", {...input, includeSummary: true}));
    assert.equal(optedIn.status, 200);
    assert.deepEqual(await optedIn.json(), {...edits, summary});
    assert.equal((await handler(request("/ai-integration", {...input, includeSummary: "true"}))).status, 400);
    assert.deepEqual(calls, [
        {...input, apiKey: KEY}, {...input, includeSummary: true, apiKey: KEY},
    ]);
});

test("hosted generation forwards a traceback", async () => {
    const input = {provider: "openai", prompt: "Explain this error", traceback: "NameError: sensor\r\n"};
    const explanation = {explanation: "The sensor name was used before it was defined."};
    const generate = test.mock.fn(async generation => {
        assert.deepEqual(generation, {...input, apiKey: KEY});
        return explanation;
    });
    const handler = createHostedAiHandler({generate});
    const valid = await handler(request("/ai-integration", input));
    assert.equal(valid.status, 200);
    assert.deepEqual(await valid.json(), explanation);
    assert.equal((await handler(request("/ai-integration", {...input, source: ""}))).status, 400);
    assert.equal(generate.mock.callCount(), 1);
});

test("selected-provider model discovery preserves successful empty lists and fixed fallback metadata", async () => {
    const calls = [];
    const handler = createHostedAiHandler({listModels: async (input, options) => {
        calls.push(input);
        assert.equal(options.signal.aborted, false);
        if (input.provider === "anthropic") throw new Error(KEY + " private upstream details");
        return input.provider === "ollama" ? [defaultModelEntry("ollama")] : [];
    }});
    assert.deepEqual(await (await handler(request("/ai-integration/models", {provider: "openai"}))).json(), {models: []});
    const result = await (await handler(request("/ai-integration/models", {provider: "anthropic"}))).json();
    assert.deepEqual(result.models, [defaultModelEntry("anthropic")]);
    assert.equal(typeof result.error, "string");
    assert.ok(!JSON.stringify(result).includes(KEY));
    const ollama = await handler(request("/ai-integration/models", {provider: "ollama"}));
    assert.deepEqual(await ollama.json(), {models: [defaultModelEntry("ollama")]});
    assert.deepEqual(calls, ["openai", "anthropic", "ollama"].map(provider => ({provider, apiKey: KEY})));
});

test("hosted model discovery reports rejected keys while keeping the default model available", async () => {
    const handler = createHostedAiHandler({fetchImpl: async () => new Response(KEY, {status: 403})});
    for (const provider of ["openai", "ollama"]) {
        const response = await handler(request("/ai-integration/models", {provider}));
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), {
            models: [defaultModelEntry(provider)],
            error: "Could not load available models. Showing the default model.",
            errorCode: "provider_auth",
        });
    }
});

test("hosted adapter uses fixed upstream HTTPS endpoints, no caching and manual redirects", async () => {
    const calls = [];
    const handler = createHostedAiHandler({fetchImpl: async (url, options) => {
        calls.push({url, options});
        assert.equal(options.redirect, "manual");
        assert.equal(options.credentials, "omit");
        assert.equal(Object.hasOwn(options, "cache"), false);
        assert.equal(options.headers["Cache-Control"], "no-cache, no-store");
        assert.deepEqual(options.cf, {cacheTtlByStatus: {"100-599": -1}});
        if (url.endsWith("/models")) return json({data: []});
        if (url.endsWith("/messages")) return json({type: "message", role: "assistant", stop_reason: "end_turn", content: [{type: "text", text: '{"source":"print(1)"}'}]});
        return new Response(KEY + " private upstream response", {status: 302, headers: {Location: "https://attacker.example"}});
    }});
    assert.equal((await handler(request())).status, 502);
    assert.deepEqual(await (await handler(request("/ai-integration/models", {provider: "openai"}))).json(), {models: []});
    assert.deepEqual(await (await handler(request("/ai-integration", {...INPUT, provider: "anthropic"}))).json(), {source: "print(1)"});
    assert.deepEqual(calls.map(call => call.url), ["https://api.openai.com/v1/responses", "https://api.openai.com/v1/models", "https://api.anthropic.com/v1/messages"]);
    assert.equal(calls[0].options.headers.Authorization, "Bearer " + KEY);
    assert.equal(calls[2].options.headers["x-api-key"], KEY);
    assert.equal(calls[2].options.headers.Authorization, undefined);
});

test("failures are sanitized and client cancellation reaches the provider and pending input reads", async () => {
    const handler = createHostedAiHandler({generate: async () => {throw new Error(KEY + INPUT.prompt);}});
    const response = await handler(request());
    assert.equal(response.status, 500);
    assert.ok(!(await response.text()).includes(KEY));
    const safe = createHostedAiHandler({generate: async () => {throw new ProviderError("provider_auth", "The provider rejected this API key or account access.", 401);}});
    assert.equal((await safe(request())).status, 401);
    const controller = new AbortController();
    const canceling = createHostedAiHandler({fetchImpl: async (_url, options) => {
        controller.abort(new Error(KEY));
        options.signal.throwIfAborted();
    }});
    assert.equal((await canceling(request("/ai-integration", INPUT, {signal: controller.signal}))).status, 408);
    let canceled = false;
    const pendingController = new AbortController();
    const body = new ReadableStream({cancel() {canceled = true;}});
    const pending = handler(request("/ai-integration", INPUT, {body, duplex: "half", signal: pendingController.signal}));
    pendingController.abort();
    assert.equal((await pending).status, 408);
    assert.equal(canceled, true);
});

test("Pages wrappers use the same guard and have no public key-storage endpoint", async () => {
    for (const [onRequest, path] of [[generationFunction, "/ai-integration"], [modelsFunction, "/ai-integration/models"]]) {
        const response = await onRequest({request: request(path, {}, {headers: {Origin: "https://preview.pages.dev"}})});
        assert.equal(response.status, 403);
        assert.equal(response.headers.get("cache-control"), "no-store");
    }
});

test("provider validation and streamed UTF-8 responses work without Node Buffer", async () => {
    const bytes = encoder.encode(JSON.stringify({status: "completed", output: [{type: "message", role: "assistant", status: "completed",
        content: [{type: "output_text", text: JSON.stringify({source: "print('🙂 é')\n", format: true, saveAs: "é.py"})}]}]}));
    const upstream = new Response(new ReadableStream({start(controller) {
        for (let offset = 0; offset < bytes.length; offset += 7) controller.enqueue(bytes.slice(offset, offset + 7));
        controller.close();
    }}), {headers: {"Content-Type": "application/json"}});
    const original = globalThis.Buffer;
    try {
        globalThis.Buffer = undefined;
        // Node's own Response(string) constructor needs its Buffer global, so
        // construct fixtures first and exercise only our portable adapter here.
        const result = await generateProgram({...INPUT, apiKey: KEY}, {fetchImpl: async () => upstream});
        assert.deepEqual(result, {source: "print('🙂 é')\n", format: true, saveAs: "é.py"});
    } finally {
        globalThis.Buffer = original;
    }
});
