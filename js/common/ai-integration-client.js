import {AI_PROVIDERS, AI_PROVIDER_IDS as providers} from "./ai-providers.js";

export function createAiIntegrationClient(hosted, {
    fetchImpl = fetch,
    getStorage = () => window.localStorage,
} = {}) {
    async function request(path, method, body, signal, apiKey) {
        const headers = {"Content-Type": "application/json"};
        if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
        const response = await fetchImpl(path, {
            method, headers, body: JSON.stringify(body), signal,
            credentials: "omit", cache: "no-store", redirect: "error",
        });
        const result = await response.json().catch(() => null);
        if (!response.ok) {
            throw Object.assign(new Error(typeof result?.error === "string" ? result.error : "The AI request failed. Try again."), {status: response.status});
        }
        return result;
    }

    function keySetting(provider) {
        if (!providers.includes(provider)) throw new Error("Choose an AI provider.");
        return `ai-integration-key-${provider}`;
    }

    function readKey(provider) {
        // The generic preference helpers log values. Access localStorage
        // directly so saved keys stay out of those logs.
        return getStorage().getItem(keySetting(provider));
    }

    return {
        keys(method, body, signal) {
            if (!hosted) return request("/ai-integration/keys", method, body, signal);
            signal?.throwIfAborted();
            if (method === "PUT") {
                const {provider, apiKey} = body;
                if (typeof apiKey !== "string" || apiKey.length < 1 || apiKey.length > 512 || /[^\x21-\x7e]/.test(apiKey)) {
                    throw new Error("Enter an API key of 1–512 printable characters without spaces.");
                }
                getStorage().setItem(keySetting(provider), apiKey);
            } else if (method === "DELETE") {
                getStorage().removeItem(keySetting(body.provider));
            }
            return Object.fromEntries(providers.map(provider => [provider, Boolean(readKey(provider))]));
        },

        async models(signal) {
            if (!hosted) return request("/ai-integration/models", "POST", {}, signal);
            signal?.throwIfAborted();
            const entries = await Promise.all(providers.map(async provider => {
                const key = readKey(provider);
                if (!key) return [provider, null];
                try {
                    return [provider, await request("/ai-integration/models", "POST", {provider}, signal, key)];
                } catch (error) {
                    signal?.throwIfAborted();
                    if (error?.name === "AbortError") throw error;
                    return [provider, {
                        models: [], error: `Could not check ${AI_PROVIDERS[provider]} models.`,
                        ...([401, 403].includes(error?.status) ? {errorCode: "provider_auth"} : {}),
                    }];
                }
            }));
            return Object.fromEntries(entries);
        },

        generate(body, signal) {
            const key = hosted ? readKey(body.provider) : null;
            if (hosted && !key) throw new Error("Save an API key for this provider in Settings first.");
            return request("/ai-integration", "POST", body, signal, key);
        },
    };
}
