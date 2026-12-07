// Mount only in the local AI development mode. The key endpoint never returns
// a stored credential; this section receives presence flags only.
export function mountAskAiSettings(container) {
    const section = document.createElement("section");
    section.className = "ask-ai-settings";
    section.style.gridColumn = "1 / -1";
    section.style.minWidth = "0";
    section.setAttribute("aria-labelledby", "ask-ai-settings-title");
    // All interpolated values below are fixed provider names, never credentials.
    section.innerHTML = `
        <style>
            .ask-ai-settings { border-top: 1px solid #888; padding-top: .8rem; margin-top: .25rem; }
            .ask-ai-settings h3 { margin: 0 0 .5rem; font-size: 1.1rem; }
            .ask-ai-settings p { margin: .45rem 0; line-height: 1.4; }
            .ask-ai-settings fieldset { border: 0; padding: 0; margin: 1rem 0; min-width: 0; }
            .ask-ai-settings .ask-ai-key-header { display: flex; flex-wrap: wrap; align-items: baseline;
                justify-content: space-between; gap: .25rem .5rem; margin-bottom: .3rem; }
            .ask-ai-settings .ask-ai-key-label { font-weight: 600; }
            .ask-ai-settings input { box-sizing: border-box; min-width: 0; padding: .45rem; font: inherit; }
            .ask-ai-settings .ask-ai-key-actions { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; margin-top: .5rem; }
            .ask-ai-settings button { padding: .4rem .65rem; cursor: pointer; }
            .ask-ai-settings button:disabled { cursor: default; opacity: .55; }
            .ask-ai-settings .ask-ai-key-presence { font-size: .85rem; }
            .ask-ai-settings .ask-ai-key-status { font-size: .9rem; min-height: 1.3em; }
            .ask-ai-settings .ask-ai-key-info { display: none; }
            @media (max-width: 767px) {
                .ask-ai-settings .ask-ai-settings-header {
                    display: flex; flex-wrap: wrap; align-items: center; column-gap: .25rem;
                }
                .ask-ai-settings .ask-ai-settings-header h3 { margin: 0; }
                .ask-ai-settings .ask-ai-key-info {
                    display: inline-grid; place-items: center; width: 44px; height: 44px;
                    padding: 0; border: 0; background: none; color: inherit; font-size: 1rem;
                }
                .ask-ai-settings .ask-ai-key-note { flex-basis: 100%; }
                .ask-ai-settings .ask-ai-key-info[aria-expanded="false"] + .ask-ai-key-note { display: none; }
            }
        </style>
        <div class="ask-ai-settings-header">
            <h3 id="ask-ai-settings-title">AI provider keys</h3>
            <button type="button" class="ask-ai-key-info" aria-label="About API key storage"
                aria-expanded="false" aria-controls="ask-ai-key-note">
                <i class="fa-solid fa-circle-info" aria-hidden="true"></i>
            </button>
            <p class="ask-ai-key-note" id="ask-ai-key-note">
                Keys are stored only in a private file on this device and sent to their provider over HTTPS.
                Saving a new key replaces the previous one immediately.
            </p>
        </div>
        ${[
            ["openai", "OpenAI"],
            ["anthropic", "Claude"],
        ].map(([provider, name]) => `
            <fieldset data-provider="${provider}">
                <div class="ask-ai-key-header">
                    <label class="ask-ai-key-label" for="ask-ai-settings-${provider}">${name} API key</label>
                    <span class="ask-ai-key-presence" id="ask-ai-settings-${provider}-presence" data-presence="${provider}">Checking…</span>
                </div>
                <input id="ask-ai-settings-${provider}" data-key="${provider}" type="password"
                    autocomplete="off" autocapitalize="none" spellcheck="false"
                    aria-describedby="ask-ai-settings-${provider}-presence">
                <div class="ask-ai-key-actions">
                    <button class="purple-button" type="button" data-save="${provider}" aria-label="Save ${name} API key">Save key</button>
                    <button class="purple-button" type="button" data-remove="${provider}" aria-label="Remove ${name} API key">Remove</button>
                </div>
            </fieldset>
        `).join("")}
        <p class="ask-ai-key-status" data-status role="status" aria-live="polite"></p>
    `;
    container.appendChild(section);

    const providers = ["openai", "anthropic"];
    const providerName = provider => provider === "openai" ? "OpenAI" : "Claude";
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
            const response = await fetch("/ask-ai/keys", {
                method, headers: {"Content-Type": "application/json"},
                body: JSON.stringify(body), signal: pending.signal,
                credentials: "omit", cache: "no-store", redirect: "error",
            });
            const result = await response.json().catch(() => null);
            if (closed || pending.signal.aborted) return;
            if (!response.ok || result?.error) {
                throw new Error(typeof result?.error === "string" ? result.error : "Could not update local key settings.");
            }
            if (typeof result?.openai !== "boolean" || typeof result?.anthropic !== "boolean") {
                throw new Error("The local server did not return saved-key status.");
            }
            flags = {openai: result.openai, anthropic: result.anthropic};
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

    const keyInfoButton = section.querySelector(".ask-ai-key-info");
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
