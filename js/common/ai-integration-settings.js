import {AI_PROVIDERS, AI_PROVIDER_IDS as providers} from "./ai-providers.js";
import {MAX_PASSPHRASE_LENGTH, MIN_PASSPHRASE_LENGTH} from "./ai-integration-key-store.js";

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
        ? "Keys are saved in this browser. The beta server forwards them to your provider over HTTPS."
        : client.protection
            ? "Keys are saved in this browser. The preview forwards them to your provider over HTTPS."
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
            .ai-integration-settings .ai-key-protection { margin: .8rem 0; }
            .ai-integration-settings .ai-key-protection summary { cursor: pointer; font-weight: 600; }
            .ai-integration-settings .ai-key-protection[open] ~ [data-provider] { margin: .5rem 0; }
            .ai-integration-settings .ai-key-protection[open] ~ [data-provider] > .ai-integration-key-header { margin-bottom: 0; }
            .ai-integration-settings .ai-key-protection[open] ~ [data-provider] > :is([data-key], .ai-integration-key-actions) { display: none; }
            .ai-integration-settings .ai-key-passphrase-fields { display: flex; flex-wrap: wrap; gap: .45rem .65rem; margin: .5rem 0; }
            .ai-integration-settings .ai-key-passphrase-field { flex: 1 1 12rem; display: grid; align-content: start; gap: .2rem; min-width: 0; }
            .ai-integration-settings .ai-key-passphrase-field input[aria-invalid="true"] { outline: 2px solid #a3223c; }
            .ai-integration-settings .ai-key-field-error { color: #a3223c; font-size: .85rem; }
            .ai-integration-settings [hidden] { display: none; }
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
                Saving again replaces the key.
            </p>
        </div>
        ${client.protection ? `
            <details class="ai-key-protection" data-protection hidden>
                <summary>Passphrase protection</summary>
                <p data-protection-description></p>
                <form data-passphrase-form autocomplete="off" novalidate>
                    <div class="ai-key-passphrase-fields">
                        <div class="ai-key-passphrase-field">
                            <label for="ai-key-passphrase" data-passphrase-label>Create passphrase</label>
                            <input id="ai-key-passphrase" type="password" data-passphrase maxlength="${MAX_PASSPHRASE_LENGTH}"
                                required autocomplete="off" aria-describedby="ai-key-passphrase-error">
                            <span id="ai-key-passphrase-error" class="ai-key-field-error" role="alert" hidden></span>
                        </div>
                        <div class="ai-key-passphrase-field" data-confirm-field>
                            <label for="ai-key-confirm-passphrase">Confirm passphrase</label>
                            <input id="ai-key-confirm-passphrase" type="password" data-confirm maxlength="${MAX_PASSPHRASE_LENGTH}"
                                autocomplete="off" aria-describedby="ai-key-confirm-error">
                            <span id="ai-key-confirm-error" class="ai-key-field-error" role="alert" hidden></span>
                        </div>
                    </div>
                    <button class="purple-button" type="submit" data-passphrase-action>Turn on protection</button>
                </form>
                <div class="ai-integration-key-actions" data-protection-actions hidden>
                    <button class="purple-button" type="button" data-lock>Lock now</button>
                    <button class="purple-button" type="button" data-disable>Turn off protection</button>
                </div>
                <button class="purple-button" type="button" data-reset hidden>Reset saved keys</button>
            </details>
        ` : ""}
        ${providers.map(provider => {
            const name = AI_PROVIDERS[provider];
            return `
            <fieldset data-provider="${provider}">
                <div class="ai-integration-key-header">
                    <label class="ai-integration-key-label" for="ai-integration-settings-${provider}">${name} API key</label>
                    <span class="ai-integration-key-presence" id="ai-integration-settings-${provider}-presence">
                        <span data-presence="${provider}">Checking…</span>
                        <span class="fa-solid fa-lock" role="img" data-protected-icon="${provider}" hidden></span>
                    </span>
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
        actions: section.querySelector(`[data-provider="${provider}"] .ai-integration-key-actions`),
        input: section.querySelector(`[data-key="${provider}"]`),
        save: section.querySelector(`[data-save="${provider}"]`),
        remove: section.querySelector(`[data-remove="${provider}"]`),
        presence: section.querySelector(`[data-presence="${provider}"]`),
        protectedIcon: section.querySelector(`[data-protected-icon="${provider}"]`),
    }]));
    const status = section.querySelector("[data-status]");
    const protection = section.querySelector("[data-protection]");
    const passphraseForm = protection?.querySelector("[data-passphrase-form]");
    const passphrase = passphraseForm?.querySelector("[data-passphrase]");
    const passphraseLabel = passphraseForm?.querySelector("[data-passphrase-label]");
    const passphraseError = passphraseForm?.querySelector("#ai-key-passphrase-error");
    const confirmation = passphraseForm?.querySelector("[data-confirm]");
    const confirmationError = passphraseForm?.querySelector("#ai-key-confirm-error");
    const passphraseAction = passphraseForm?.querySelector("[data-passphrase-action]");
    const protectionDescription = protection?.querySelector("[data-protection-description]");
    const protectionActions = protection?.querySelector("[data-protection-actions]");
    const resetButton = protection?.querySelector("[data-reset]");
    const listeners = [];
    let flags = null;
    let keyProtection = "off";
    let presenceUnknown = false;
    let busy = false;
    let closed = false;
    let controller = null;

    function render() {
        if (closed) return;
        const locked = keyProtection === "locked";
        const unlocked = keyProtection === "unlocked";
        if (protection) {
            protection.hidden = flags === null;
            protection.querySelector("summary").textContent = locked ? "Passphrase protection (locked)"
                : unlocked ? "Passphrase protection (unlocked)" : "Passphrase protection";
            protectionDescription.textContent = locked ? "Enter your passphrase to unlock saved keys."
                : unlocked ? "New and replacement keys are encrypted when you save them."
                : `One passphrase protects all current and future keys. Use at least ${MIN_PASSPHRASE_LENGTH} characters. If you forget it, re-enter your API keys.`;
            passphraseForm.hidden = unlocked;
            passphraseLabel.textContent = locked ? "Passphrase" : "Create passphrase";
            passphraseAction.textContent = locked ? "Unlock keys" : "Turn on protection";
            passphraseForm.querySelector("[data-confirm-field]").hidden = locked;
            confirmation.disabled = locked || busy;
            confirmation.required = !locked;
            passphrase.disabled = busy;
            passphraseAction.disabled = busy;
            protectionActions.hidden = !unlocked;
            resetButton.hidden = !locked;
            for (const button of protectionActions.querySelectorAll("button")) button.disabled = busy;
            resetButton.disabled = busy;
        }
        for (const provider of providers) {
            const row = controls[provider];
            const hasKey = flags?.[provider] === true;
            const saveAction = hasKey ? "Replace" : "Save";
            row.input.hidden = row.actions.hidden = locked;
            row.input.disabled = busy || locked;
            row.save.textContent = `${saveAction} key`;
            row.save.setAttribute("aria-label", `${saveAction} ${providerName(provider)} API key`);
            row.save.disabled = busy || locked || !row.input.value.trim();
            row.remove.disabled = busy || locked || !hasKey;
            const protectedKey = hasKey && keyProtection !== "off";
            row.presence.hidden = protectedKey;
            row.protectedIcon.hidden = !protectedKey;
            if (protectedKey) {
                const description = locked ? "Protected by passphrase, locked" : "Protected by passphrase";
                row.protectedIcon.setAttribute("aria-label", description);
                row.protectedIcon.title = description;
            } else if (flags === null) {
                row.presence.textContent = busy ? "Checking…" : "Status unavailable";
            } else if (presenceUnknown) {
                row.presence.textContent = "Unlock to check";
            } else {
                row.presence.textContent = hasKey ? "Stored Locally" : "Not saved";
            }
        }
    }

    async function run(operation, pendingMessage, successMessage = "", {errorAtPassphrase = false} = {}) {
        if (busy || closed) return;
        busy = true;
        controller = new AbortController();
        const pending = controller;
        let focusPassphrase = false;
        render();
        status.textContent = pendingMessage;
        try {
            const result = await operation(pending.signal);
            if (closed || pending.signal.aborted) return;
            const valid = result && providers.every(provider => typeof result[provider] === "boolean"
                || (provider === "ollama" && !Object.hasOwn(result, provider)));
            if (!valid) throw new Error("Could not read saved-key status.");
            // Older local servers do not include the newly added provider.
            flags = Object.fromEntries(providers.map(provider => [provider, result[provider] === true]));
            const wasLocked = keyProtection === "locked";
            keyProtection = result.protection ?? "off";
            presenceUnknown = keyProtection === "locked" && result.presenceUnknown === true;
            if (protection && keyProtection === "locked" && !wasLocked) {
                protection.open = true;
                for (const provider of providers) controls[provider].input.value = "";
                focusPassphrase = true;
            }
            status.textContent = successMessage;
        } catch (error) {
            if (!closed && !pending.signal.aborted) {
                const message = String(error.message || "Could not reach local key settings.");
                if (errorAtPassphrase) {
                    status.textContent = "";
                    protection.open = true;
                    setFieldError(passphrase, passphraseError, message);
                    focusPassphrase = true;
                } else {
                    status.textContent = message;
                }
            }
        } finally {
            if (controller === pending) controller = null;
            busy = false;
            render();
            if (focusPassphrase && !closed) passphrase.focus();
        }
    }

    function request(method, body, successMessage) {
        return run(signal => client.keys(method, body, signal),
            method === "POST" ? "Checking saved keys…" : "Updating key…", successMessage);
    }

    function listen(element, event, callback) {
        element.addEventListener(event, callback);
        listeners.push([element, event, callback]);
    }

    function setFieldError(field, help, message) {
        if (help.textContent !== message) help.textContent = message;
        help.hidden = !message;
        if (message) field.setAttribute("aria-invalid", "true");
        else field.removeAttribute("aria-invalid");
        return Boolean(message);
    }

    const keyInfoButton = section.querySelector(".ai-integration-key-info");
    listen(keyInfoButton, "click", () => {
        keyInfoButton.setAttribute("aria-expanded", String(keyInfoButton.getAttribute("aria-expanded") !== "true"));
    });

    if (protection) {
        function validatePassphrase() {
            let message = "";
            if (!passphrase.value.trim()) {
                message = "Enter a passphrase.";
            } else if (keyProtection === "off" && passphrase.value.length < MIN_PASSPHRASE_LENGTH) {
                message = `Use at least ${MIN_PASSPHRASE_LENGTH} characters.`;
            }
            return setFieldError(passphrase, passphraseError, message);
        }

        function validateConfirmation() {
            const message = !confirmation.value ? "Re-enter your passphrase."
                : confirmation.value !== passphrase.value ? "Passphrases don’t match." : "";
            return setFieldError(confirmation, confirmationError, message);
        }

        listen(passphrase, "blur", () => { if (passphrase.value) validatePassphrase(); });
        listen(passphrase, "input", () => {
            if (!passphraseError.hidden) validatePassphrase();
            if (!confirmationError.hidden) validateConfirmation();
        });
        listen(confirmation, "blur", () => {
            if (confirmation.value && passphraseError.hidden) validateConfirmation();
        });
        listen(confirmation, "input", () => { if (!confirmationError.hidden) validateConfirmation(); });

        listen(passphraseForm, "submit", async event => {
            event.preventDefault();
            const value = passphrase.value;
            const locked = keyProtection === "locked";
            if (validatePassphrase()) {
                passphrase.focus();
                return;
            }
            if (!locked && validateConfirmation()) {
                confirmation.focus();
                return;
            }
            passphrase.value = confirmation.value = "";
            if (locked) {
                await run(signal => client.protection.unlock(value, signal),
                    "Unlocking keys…", "Saved keys unlocked.", {errorAtPassphrase: true});
            } else {
                await run(signal => client.protection.protect(value, signal), "Encrypting saved keys…", "Passphrase protection enabled.");
            }
            if (!closed && keyProtection === "unlocked") {
                protection.open = false;
                protection.querySelector("summary").focus();
            }
        });
        listen(protection.querySelector("[data-lock]"), "click", () => run(
            signal => client.protection.lock(signal), "Locking saved keys…", "Saved keys locked."));
        listen(protection.querySelector("[data-disable]"), "click", () => {
            if (window.confirm("Turn off protection and save your API keys without encryption?")) {
                return run(signal => client.protection.disable(signal), "Turning off protection…", "Passphrase protection turned off.");
            }
        });
        listen(resetButton, "click", () => {
            if (window.confirm("Remove all saved API keys and their passphrase? You’ll need to enter your API keys again.")) {
                return run(signal => client.protection.reset(signal), "Removing saved keys…", "Saved keys removed.");
            }
        });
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
        if (passphrase) passphrase.value = confirmation.value = "";
        for (const provider of providers) controls[provider].input.value = "";
        for (const [element, event, callback] of listeners) element.removeEventListener(event, callback);
        section.remove();
    };
}
