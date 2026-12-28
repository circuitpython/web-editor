import { Readable } from "node:stream";
import { AI_PROVIDER_IDS } from "../../js/common/ai-providers.js";
import { generateProgram, listProviderModels, resolveModel, resolveEffort, validateProgramInput, defaultModelEntry, ProviderError } from "./providers.js";
import { createKeyStore, KeyStoreError } from "./key-store.js";
import { createHostedAiHandler } from "./hosted-endpoint.js";

const BODY_LIMIT = 512 * 1024;

class RequestError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

function send(response, status, body) {
    if (response.destroyed) return;
    response.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        ...(status === 413 ? { Connection: "close" } : {}),
    });
    response.end(JSON.stringify(body));
}

async function readInput(request) {
    if (Number(request.headers["content-length"]) > BODY_LIMIT) {
        throw new RequestError(413, "The request is too large.");
    }
    const chunks = [];
    let bytes = 0;
    for await (const chunk of request.iterator({destroyOnReturn: false})) {
        bytes += chunk.length;
        if (bytes > BODY_LIMIT) throw new RequestError(413, "The request is too large.");
        chunks.push(chunk);
    }
    try {
        const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error();
        return input;
    } catch {
        throw new RequestError(400, "Invalid request data.");
    }
}

function fields(input, allowed) {
    if (Object.keys(input).some(key => !allowed.includes(key))) throw new RequestError(400, "Invalid request data.");
    return input;
}

// Loopback-only endpoints keep persisted keys on this computer; the browser
// receives only presence flags and generated source, never a saved key.
export function createAiIntegrationMiddleware({generate = generateProgram, listModels = listProviderModels, keyStore = createKeyStore(), browserKeys = false} = {}) {
    return async (request, response, next) => {
        const path = request.url?.split("?", 1)[0];
        if (path !== "/ai-integration" && path !== "/ai-integration/keys" && path !== "/ai-integration/models") return next();
        const { remoteAddress, localPort } = request.socket;
        const host = request.headers.host;
        const origin = `http://${host}`;
        const localHost = host === `localhost:${localPort}` || host === `127.0.0.1:${localPort}`;
        if (remoteAddress !== "127.0.0.1" || !localHost || request.headers.origin !== origin) {
            return send(response, 403, { error: "Open the AI panel from the local editor." });
        }
        if (request.url !== path) return send(response, 400, { error: "Invalid request URL." });
        if (browserKeys && path === "/ai-integration/keys") {
            return send(response, 404, {error: "Manage your API keys in the browser."});
        }
        const methods = path === "/ai-integration/keys" ? ["POST", "PUT", "DELETE"] : ["POST"];
        if (!methods.includes(request.method)) {
            response.setHeader("Allow", methods.join(", "));
            return send(response, 405, { error: "Use an allowed request method." });
        }
        if (!/^application\/json(?:\s*;|$)/i.test(request.headers["content-type"] ?? "")) {
            return send(response, 415, { error: "Use a JSON request." });
        }
        const controller = new AbortController();
        response.once("close", () => {
            if (!response.writableEnded) controller.abort();
        });
        try {
            if (browserKeys) {
                const handleRequest = createHostedAiHandler({generate, listModels, localOrigin: origin});
                const result = await handleRequest(new Request(origin + path, {
                    method: request.method,
                    headers: request.headers,
                    body: Readable.toWeb(request),
                    duplex: "half",
                    signal: controller.signal,
                }));
                const body = await result.text();
                if (!response.destroyed) response.writeHead(result.status, Object.fromEntries(result.headers)).end(body);
                return;
            }
            const input = await readInput(request);
            if (path === "/ai-integration/keys") {
                if (request.method === "POST") {
                    fields(input, []);
                    return send(response, 200, await keyStore.status());
                }
                fields(input, request.method === "PUT" ? ["provider", "apiKey"] : ["provider"]);
                const status = request.method === "PUT"
                    ? await keyStore.set(input.provider, input.apiKey)
                    : await keyStore.remove(input.provider);
                return send(response, 200, status);
            }
            if (path === "/ai-integration/models") {
                fields(input, []);
                const entries = await Promise.all(AI_PROVIDER_IDS.map(async provider => {
                    const apiKey = await keyStore.get(provider);
                    if (!apiKey) return [provider, null];
                    try {
                        const models = await listModels({provider, apiKey}, {signal: controller.signal});
                        return [provider, {models}];
                    } catch {
                        // Listing permissions can differ from generation permissions.
                        // Retain a usable default without exposing upstream errors.
                        return [provider, {
                            models: [defaultModelEntry(provider)],
                            error: "Could not load available models. Showing the default model.",
                        }];
                    }
                }));
                return send(response, 200, Object.fromEntries(entries));
            }
            const {provider, model, effort} = fields(input, ["provider", "prompt", "source", "files", "traceback", "model", "effort", "includeSummary"]);
            const selectedModel = resolveModel(provider, model);
            resolveEffort(provider, selectedModel, effort);
            const apiKey = await keyStore.get(provider);
            if (!apiKey) throw new RequestError(400, "Save an API key for this provider first.");
            const generation = {...input, apiKey};
            validateProgramInput(generation);
            send(response, 200, await generate(generation, { signal: controller.signal }));
        } catch (error) {
            const expected = error instanceof RequestError || error instanceof ProviderError || error instanceof KeyStoreError;
            send(response, expected ? error.status : 500,
                { error: expected ? error.message : "Could not complete the AI request. Try again." });
        }
    };
}
