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
            .ask-ai-settings .ask-ai-key-label { display: block; font-weight: 600; margin-bottom: .3rem; }
            .ask-ai-settings input { box-sizing: border-box; min-width: 0; padding: .45rem; font: inherit; }
            .ask-ai-settings .ask-ai-key-actions { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; margin-top: .5rem; }
            .ask-ai-settings button { padding: .4rem .65rem; cursor: pointer; }
            .ask-ai-settings button:disabled { cursor: default; opacity: .55; }
            .ask-ai-settings .ask-ai-key-presence { font-size: .85rem; }
            .ask-ai-settings .ask-ai-key-status { font-size: .9rem; min-height: 1.3em; }
        </style>
        <h3 id="ask-ai-settings-title">AI provider keys</h3>
        <p>The editor saves API keys only in a private file on this computer and keeps them hidden in Settings.
            The editor sends each key over HTTPS to check its provider's model list. When you apply an edit, it uses the selected provider's key to authenticate the request.</p>
        <p>Saving a new key replaces any saved key for that provider. Changes take effect immediately.</p>
        ${[
            ["openai", "OpenAI"],
            ["anthropic", "Claude"],
        ].map(([provider, name]) => `
            <fieldset data-provider="${provider}">
                <label class="ask-ai-key-label" for="ask-ai-settings-${provider}">${name} API key</label>
                <input id="ask-ai-settings-${provider}" data-key="${provider}" type="password"
                    autocomplete="off" autocapitalize="none" spellcheck="false"
                    aria-describedby="ask-ai-settings-${provider}-presence">
                <div class="ask-ai-key-actions">
                    <button class="purple-button" type="button" data-save="${provider}" aria-label="Save ${name} API key">Save key</button>
                    <button class="purple-button" type="button" data-remove="${provider}" aria-label="Remove ${name} API key">Remove</button>
                    <span class="ask-ai-key-presence" id="ask-ai-settings-${provider}-presence" data-presence="${provider}">Checking…</span>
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
                : hasKey ? "Saved locally" : "Not saved";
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
