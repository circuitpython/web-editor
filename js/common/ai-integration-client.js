import {AI_PROVIDERS, AI_PROVIDER_IDS as providers} from "./ai-providers.js";
import {createBrowserKeyStore, LockedApiKeysError} from "./ai-integration-key-store.js";

export function createAiIntegrationClient(browserKeys, {
    fetchImpl = fetch,
    getStorage = () => window.localStorage,
} = {}) {
    const keyStore = browserKeys ? createBrowserKeyStore({getStorage}) : null;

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

    return {
        protection: keyStore && {
            protect: keyStore.protect,
            unlock: keyStore.unlock,
            lock: keyStore.lock,
            disable: keyStore.disable,
            reset: keyStore.reset,
        },

        async keys(method, body, signal) {
            if (!keyStore) return request("/ai-integration/keys", method, body, signal);
            if (method === "PUT") return keyStore.set(body.provider, body.apiKey, signal);
            if (method === "DELETE") return keyStore.remove(body.provider, signal);
            return keyStore.status(signal);
        },

        async models(signal) {
            if (!keyStore) return request("/ai-integration/models", "POST", {}, signal);
            let savedKeys;
            try {
                savedKeys = await Promise.all(providers.map(provider => keyStore.get(provider, signal)));
            } catch (error) {
                if (!(error instanceof LockedApiKeysError)) throw error;
                return {...Object.fromEntries(providers.map(provider => [provider, null])), keysLocked: true};
            }
            signal?.throwIfAborted();
            const entries = await Promise.all(providers.map(async (provider, index) => {
                const key = savedKeys[index];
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

        async generate(body, signal) {
            const key = keyStore ? await keyStore.get(body.provider, signal) : null;
            if (keyStore && !key) throw new Error("Save an API key for this provider in Settings first.");
            return request("/ai-integration", "POST", body, signal, key);
        },
    };
}
