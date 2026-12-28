import {
    generateProgram, listProviderModels, defaultModelEntry,
    validateProgramInput, validateProvider, validateApiKey, ProviderError,
} from "./providers.js";

export const HOSTED_AI_ORIGIN = "https://code-beta.circuitpython.org";
const BODY_LIMIT = 512 * 1024;
const BODY_TIMEOUT_MS = 10_000;
const MODELS_FALLBACK = "Could not load available models. Showing the default model.";

class RequestError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

function send(status, body, extraHeaders = {}) {
    return new Response(JSON.stringify(body), {status, headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        ...extraHeaders,
    }});
}

async function readInput(request) {
    request.signal.throwIfAborted();
    if (Number(request.headers.get("Content-Length")) > BODY_LIMIT) throw new RequestError(413, "The request is too large.");
    const reader = request.body?.getReader();
    if (!reader) throw new RequestError(400, "Invalid request data.");
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(BODY_TIMEOUT_MS)]);
    let onAbort;
    const aborted = new Promise((_, reject) => {
        onAbort = () => {
            reject(new RequestError(408, "The AI request was canceled or took too long to arrive."));
            reader.cancel().catch(() => {});
        };
        signal.addEventListener("abort", onAbort, {once: true});
        if (signal.aborted) onAbort();
    });
    const chunks = [];
    let size = 0;
    try {
        while (true) {
            const {done, value} = await Promise.race([aborted, reader.read()]);
            if (done) break;
            size += value.byteLength;
            if (size > BODY_LIMIT) {
                await reader.cancel();
                throw new RequestError(413, "The request is too large.");
            }
            chunks.push(value);
        }
    } finally {
        signal.removeEventListener("abort", onAbort);
        reader.releaseLock();
    }
    try {
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
        const input = JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(bytes));
        if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error();
        return input;
    } catch {
        throw new RequestError(400, "Invalid request data.");
    }
}

function fields(input, allowed) {
    if (Object.keys(input).some(key => !allowed.includes(key))) throw new RequestError(400, "Invalid request data.");
}

/** Request-scoped BYOK endpoints for the beta origin or an explicit loopback preview. */
export function createHostedAiHandler({generate = generateProgram, listModels = listProviderModels, fetchImpl = fetch, localOrigin} = {}) {
    if (localOrigin !== undefined) {
        const url = new URL(localOrigin);
        if (url.origin !== localOrigin || url.protocol !== "http:" || !url.port
                || !["127.0.0.1", "localhost"].includes(url.hostname)) {
            throw new Error("Browser-key preview requires a loopback HTTP origin with a port.");
        }
    }
    const allowedOrigin = localOrigin ?? HOSTED_AI_ORIGIN;
    // Older Workers reject the standard fetch cache option. Keep provider
    // responses out of the cache using Workers' own controls.
    const providerFetch = (url, {cache: _cache, ...options}) => fetchImpl(url, {
        ...options,
        headers: {...options.headers, "Cache-Control": "no-cache, no-store"},
        cf: {cacheTtlByStatus: {"100-599": -1}},
        // Older Workers can ignore redirect:"error". Manual never follows.
        redirect: "manual",
    });
    return async request => {
        try {
            const url = new URL(request.url);
            if (url.origin !== allowedOrigin || request.headers.get("Origin") !== allowedOrigin) {
                throw new RequestError(403, "Open the AI panel from the beta editor.");
            }
            if (request.url.includes("?") || url.hash) throw new RequestError(400, "Invalid request URL.");
            if (url.pathname !== "/ai-integration" && url.pathname !== "/ai-integration/models") {
                throw new RequestError(404, "Endpoint not found.");
            }
            if (request.method !== "POST") return send(405, {error: "Use POST for the AI request."}, {Allow: "POST"});
            if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("Content-Type") ?? "")) {
                throw new RequestError(415, "Use a JSON request.");
            }
            const authorization = /^Bearer ([\x21-\x7e]{1,512})$/.exec(request.headers.get("Authorization") ?? "");
            if (!authorization) throw new RequestError(401, "A provider API key is required in the Authorization header.");
            const apiKey = authorization[1];
            validateApiKey(apiKey);
            const input = await readInput(request);
            const options = {signal: request.signal, fetchImpl: providerFetch};
            if (url.pathname === "/ai-integration/models") {
                fields(input, ["provider"]);
                validateProvider(input.provider);
                try {
                    return send(200, {models: await listModels({provider: input.provider, apiKey}, options)});
                } catch (error) {
                    const fallback = {models: [defaultModelEntry(input.provider)], error: MODELS_FALLBACK};
                    if (error instanceof ProviderError && error.code === "provider_auth") {
                        fallback.errorCode = "provider_auth";
                    }
                    return send(200, fallback);
                }
            }
            fields(input, ["provider", "prompt", "source", "files", "traceback", "model", "effort", "includeSummary"]);
            const generation = {...input, apiKey};
            validateProgramInput(generation);
            return send(200, await generate(generation, options));
        } catch (error) {
            const expected = error instanceof RequestError || error instanceof ProviderError;
            return send(expected ? error.status : request.signal.aborted ? 408 : 500, {
                error: expected ? error.message : request.signal.aborted ? "The AI request was canceled." : "Could not complete the AI request. Try again.",
            });
        }
    };
}

export const handleHostedAiRequest = createHostedAiHandler();
