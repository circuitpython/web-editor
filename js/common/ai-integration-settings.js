import {AI_PROVIDERS, AI_PROVIDER_IDS as providers} from "./ai-providers.js";

export function createAiIntegrationSettingsDialog(client, hosted) {
    const dialog = document.querySelector(".ai-integration-settings-dialog");
    const content = dialog.querySelector(".ai-integration-settings-content");
    let opened = null;

    return {
        open() {
            if (opened) return opened;
            dialog.showModal();
            const cleanup = mountAiIntegrationSettings(content, client, hosted);
            opened = new Promise(resolve => dialog.addEventListener("close", () => {
                cleanup();
                opened = null;
                resolve();
            }, {once: true}));
            return opened;
        },
        close() {
            if (dialog.open) dialog.close();
        },
    };
}

// The settings controls receive presence flags for previously saved keys.
function mountAiIntegrationSettings(container, client, hosted) {
    const section = document.createElement("section");
    section.className = "ai-integration-settings";
    section.setAttribute("aria-labelledby", "ai-integration-settings-title");
    const keyStorageNote = hosted
        ? "Keys stay in this browser. For AI requests, the beta server forwards your key to its provider over HTTPS without saving it."
        : "Keys are stored only in a private file on this device and sent to their provider over HTTPS.";
    // All interpolated values below are fixed provider names, never credentials.
    section.innerHTML = `
        <style>
            .ai-integration-settings h3 { margin: 0 0 .5rem; font-size: 1.1rem; }
            .ai-integration-settings p { margin: .45rem 0; line-height: 1.4; }
            .ai-integration-settings fieldset { border: 0; padding: 0; margin: 1rem 0; min-width: 0; }
            .ai-integration-settings .ai-integration-key-header { display: flex; flex-wrap: wrap; align-items: baseline;
                justify-content: space-between; gap: .25rem .5rem; margin-bottom: .3rem; }
            .ai-integration-settings .ai-integration-key-label { font-weight: 600; }
            .ai-integration-settings input { box-sizing: border-box; min-width: 0; padding: .45rem; font: inherit; }
            .ai-integration-settings .ai-integration-key-actions { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; margin-top: .5rem; }
            .ai-integration-settings button { padding: .4rem .65rem; cursor: pointer; }
            .ai-integration-settings button:disabled { cursor: default; opacity: .55; }
            .ai-integration-settings .ai-integration-key-presence { font-size: .85rem; }
            .ai-integration-settings .ai-integration-key-status { font-size: .9rem; min-height: 1.3em; }
            .ai-integration-settings .ai-integration-key-info { display: none; }
            @media (max-width: 767px) {
                .ai-integration-settings .ai-integration-settings-header {
                    display: flex; flex-wrap: wrap; align-items: center; column-gap: .25rem;
                }
                .ai-integration-settings .ai-integration-settings-header h3 { margin: 0; }
                .ai-integration-settings .ai-integration-key-info {
                    display: inline-grid; place-items: center; width: 44px; height: 44px;
                    padding: 0; border: 0; background: none; color: inherit; font-size: 1rem;
                }
                .ai-integration-settings .ai-integration-key-note { flex-basis: 100%; }
                .ai-integration-settings .ai-integration-key-info[aria-expanded="false"] + .ai-integration-key-note { display: none; }
            }
        </style>
        <div class="ai-integration-settings-header">
            <h3 id="ai-integration-settings-title">AI provider keys</h3>
            <button type="button" class="ai-integration-key-info" aria-label="About API key storage"
                aria-expanded="false" aria-controls="ai-integration-key-note">
                <i class="fa-solid fa-circle-info" aria-hidden="true"></i>
            </button>
            <p class="ai-integration-key-note" id="ai-integration-key-note">
                ${keyStorageNote}
                Saving a new key replaces the previous one immediately.
            </p>
        </div>
        ${providers.map(provider => {
            const name = AI_PROVIDERS[provider];
            return `
            <fieldset data-provider="${provider}">
                <div class="ai-integration-key-header">
                    <label class="ai-integration-key-label" for="ai-integration-settings-${provider}">${name} API key</label>
                    <span class="ai-integration-key-presence" id="ai-integration-settings-${provider}-presence" data-presence="${provider}">Checking…</span>
                </div>
                <input id="ai-integration-settings-${provider}" data-key="${provider}" type="password"
                    autocomplete="off" autocapitalize="none" spellcheck="false"
                    aria-describedby="ai-integration-settings-${provider}-presence">
                <div class="ai-integration-key-actions">
                    <button class="purple-button" type="button" data-save="${provider}" aria-label="Save ${name} API key">Save key</button>
                    <button class="purple-button" type="button" data-remove="${provider}" aria-label="Remove ${name} API key">Remove</button>
                    ${provider === "ollama" ? '<a href="https://ollama.com/settings/keys" target="_blank" rel="noopener noreferrer" aria-label="Get an Ollama Cloud API key">Get API key</a>' : ""}
                </div>
            </fieldset>
        `; }).join("")}
        <p class="ai-integration-key-status" data-status role="status" aria-live="polite"></p>
    `;
    container.appendChild(section);

    const providerName = provider => AI_PROVIDERS[provider];
    const controls = Object.fromEntries(providers.map(provider => [provider, {
        input: section.querySelector(`[data-key="${provider}"]`),
        save: section.querySelector(`[data-save="${provider}"]`),
        remove: section.querySelector(`[data-remove="${provider}"]`),
        presence: section.querySelector(`[data-presence="${provider}"]`),
    }]));
    const status = section.querySelector("[data-status]");
    const listeners = [];
    let flags = null;
    let busy = false;
    let closed = false;
    let controller = null;

    function render() {
        if (closed) return;
        for (const provider of providers) {
            const row = controls[provider];
            const hasKey = flags?.[provider] === true;
            const saveAction = hasKey ? "Replace" : "Save";
            row.input.disabled = busy;
            row.save.textContent = `${saveAction} key`;
            row.save.setAttribute("aria-label", `${saveAction} ${providerName(provider)} API key`);
            row.save.disabled = busy || !row.input.value.trim();
            row.remove.disabled = busy || !hasKey;
            row.presence.textContent = flags === null ? (busy ? "Checking…" : "Status unavailable")
                : hasKey ? "Stored Locally" : "Not saved";
        }
    }

    async function request(method, body, successMessage = "") {
        if (busy || closed) return;
        busy = true;
        controller = new AbortController();
        const pending = controller;
        render();
        status.textContent = method === "POST" ? "Checking saved keys…" : "Updating key…";
        try {
            const result = await client.keys(method, body, pending.signal);
            if (closed || pending.signal.aborted) return;
            const valid = result && providers.every(provider => typeof result[provider] === "boolean"
                || (provider === "ollama" && !Object.hasOwn(result, provider)));
            if (!valid) throw new Error("Could not read saved-key status.");
            // Older local servers do not include the newly added provider.
            flags = Object.fromEntries(providers.map(provider => [provider, result[provider] === true]));
            status.textContent = successMessage;
        } catch (error) {
            if (!closed && !pending.signal.aborted) {
                status.textContent = String(error.message || "Could not reach local key settings.");
            }
        } finally {
            if (controller === pending) controller = null;
            busy = false;
            render();
        }
    }

    function listen(element, event, callback) {
        element.addEventListener(event, callback);
        listeners.push([element, event, callback]);
    }

    const keyInfoButton = section.querySelector(".ai-integration-key-info");
    listen(keyInfoButton, "click", () => {
        keyInfoButton.setAttribute("aria-expanded", String(keyInfoButton.getAttribute("aria-expanded") !== "true"));
    });

    for (const provider of providers) {
        const row = controls[provider];
        listen(row.input, "input", render);
        listen(row.save, "click", () => {
            if (busy || closed) return;
            const apiKey = row.input.value.trim();
            row.input.value = "";
            if (!apiKey) {
                status.textContent = `Enter the ${providerName(provider)} API key first.`;
                render();
                return;
            }
            return request("PUT", {provider, apiKey}, `${providerName(provider)} key saved locally.`);
        });
        listen(row.remove, "click", () => {
            if (busy || closed) return;
            row.input.value = "";
            return request("DELETE", {provider}, `${providerName(provider)} key removed.`);
        });
    }
    void request("POST", {});

    return function cleanup() {
        if (closed) return;
        closed = true;
        controller?.abort();
        controller = null;
        for (const provider of providers) controls[provider].input.value = "";
        for (const [element, event, callback] of listeners) element.removeEventListener(event, callback);
        section.remove();
    };
}
