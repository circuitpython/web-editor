import {mountAiPanel} from "../layout.js";
import {MAX_AI_SOURCE_BYTES, readAiEdit, readAiFiles, readAiWorkspaceEdit} from "./ai-integration-result.js";
import {loadSetting, saveSetting} from "./utilities.js";

// Local development helper. The server uses the provider keys saved in Settings.
const PROVIDERS = {openai: "OpenAI", anthropic: "Claude"};
const MODEL_FAMILIES = ["Claude Opus", "Claude Fable", "Claude Sonnet", "Claude Haiku", "Claude Mythos", "GPT"];
const EFFORT_LABELS = {
    none: "None", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max",
};

export function createAiIntegrationPanel({captureSource, applyResult, openSettings, client, mount = mountAiPanel, id = "ai-page"}) {
    const style = document.createElement("style");
    style.id = "ai-integration-panel-styles";
    style.textContent = `
        .ai-integration-panel {
            --ai-integration-link-accent: #c7a4f3;
            color: var(--editor-text-color, #ddd); background: var(--background-color, #333);
        }
        .theme-light .ai-integration-panel { --ai-integration-link-accent: #64338f; }
        .ai-integration-panel .ai-integration-content { flex: 1; min-height: 0; overflow: auto; padding: .65rem; }
        .ai-integration-panel .ai-integration-controls {
            display: flex; flex-wrap: wrap; align-items: center; gap: .25rem; margin-top: .4rem;
        }
        .ai-integration-panel .ai-integration-scope {
            display: inline-flex; align-items: center; gap: .35rem; padding: .25rem .15rem;
            font-size: .875rem; cursor: pointer;
        }
        .ai-integration-panel .ai-integration-scope :disabled { cursor: default; }
        .ai-integration-panel .ai-integration-choice {
            appearance: none; field-sizing: content; min-height: 2.75rem; min-width: 0; max-width: 100%;
            padding: .3rem .15rem; color: inherit; background: transparent; border: 0; border-radius: .2rem;
            font: inherit; font-size: 1rem; text-overflow: ellipsis;
        }
        .ai-integration-panel .ai-integration-choice:enabled { cursor: pointer; }
        .ai-integration-panel .ai-integration-choice:enabled:hover, .ai-integration-panel .ai-integration-choice:focus-visible {
            text-decoration: underline; text-underline-offset: .2em;
        }
        .ai-integration-panel .ai-integration-choice:focus-visible { outline: none; text-decoration-thickness: 2px; }
        .ai-integration-panel .ai-integration-choice option, .ai-integration-panel .ai-integration-choice optgroup {
            color: var(--editor-text-color, #ddd); background: var(--background-color, #333);
        }
        .ai-integration-panel .ai-integration-choice[data-field="model"] { flex-shrink: 2; max-width: min(100%, 18rem); }
        .ai-integration-panel .ai-integration-choice[data-field="effort"]:enabled { color: var(--ai-integration-link-accent); }
        .ai-integration-panel textarea { box-sizing: border-box; width: 100%; display: block;
            padding: .35rem .5rem; color: inherit; background: var(--background-color, #333);
            border: 1px solid #888; border-radius: .2rem; font: inherit;
            font-size: 1rem; line-height: 1.3; resize: vertical; min-height: 3.5rem; max-height: 14rem; }
        .ai-integration-panel .ai-integration-controls button { margin: 0 0 0 auto; min-height: 2.75rem; padding: .35rem .6rem; font-size: 1rem; }
        .ai-integration-panel .ai-integration-controls .ai-integration-icon-button { width: 2.75rem; flex: 0 0 2.75rem; padding: 0; }
        .ai-integration-panel .ai-integration-controls i { padding: 0; }
        .ai-integration-panel .ai-integration-controls [hidden] { display: none; }
        .ai-integration-panel button:disabled { opacity: .55; cursor: default; }
        .ai-integration-panel p { margin: 0; font-size: .875rem; line-height: 1.3; }
        .ai-integration-panel p:not(:empty) { margin-top: .4rem; }
        @media (max-width: 767px) {
            .ai-integration-panel .ai-integration-content { padding: .5rem; }
            .ai-integration-panel textarea { height: 3.5rem; }
        }
    `;
    if (!document.getElementById(style.id)) document.head.append(style);

    const panel = document.createElement("section");
    panel.id = id;
    panel.className = "ai-integration-panel";
    panel.hidden = true;
    panel.setAttribute("aria-label", "AI panel");
    // Only this fixed template uses HTML. All generated code and messages are text.
    panel.innerHTML = `
        <div class="ai-integration-content">
            <textarea data-field="prompt" rows="3" aria-label="Describe a code change"
                placeholder="Describe a code change…"></textarea>
            <div class="ai-integration-controls">
                <select class="ai-integration-choice" data-field="model" aria-label="Model" hidden></select>
                <select class="ai-integration-choice" data-field="effort" aria-label="Effort" hidden></select>
                <label class="ai-integration-scope">
                    <input type="checkbox" data-field="open-tabs"> Open Python tabs
                </label>
                <button class="purple-button" data-action="primary" type="button">
                    <i class="fa-solid" data-field="action-icon" aria-hidden="true" hidden></i>
                    <span data-field="action-label">Apply</span>
                </button>
            </div>
            <p data-field="model-status" role="status"></p>
            <p class="ai-integration-status" data-field="status" role="status"></p>
        </div>
    `;
    const field = name => panel.querySelector(`[data-field="${name}"]`);
    const promptInput = field("prompt");
    const modelInput = field("model");
    const effortInput = field("effort");
    const openTabsInput = field("open-tabs");
    modelInput.id = id === "ai-page" ? "ai-integration-model" : `${id}-model`;
    effortInput.id = id === "ai-page" ? "ai-integration-effort" : `${id}-effort`;
    const primaryAction = panel.querySelector('[data-action="primary"]');
    const actionIcon = field("action-icon");
    const actionLabel = field("action-label");
    const modelsStatus = field("model-status");
    let preferred = {provider: "openai", id: null};
    try {
        const savedModel = loadSetting("aiModel", null);
        if (Object.hasOwn(PROVIDERS, savedModel?.provider) && typeof savedModel.id === "string") {
            preferred = savedModel;
        } else if (loadSetting("aiProvider", "openai") === "anthropic") {
            preferred.provider = "anthropic";
        }
    } catch {
        // Missing, malformed, or unavailable storage falls back to OpenAI.
    }
    let effortPreferences = {};
    try {
        const savedEfforts = loadSetting("aiEfforts", {});
        if (savedEfforts && typeof savedEfforts === "object" && !Array.isArray(savedEfforts)) {
            effortPreferences = savedEfforts;
        }
    } catch {
        // The default effort is used if this browser can't load the preference.
    }
    let catalog = null;
    let choices = [];
    let modelCheck = null;
    let generation = 0;
    let controller = null;
    let busy = false;
    let settingsOpening = false;

    function status(message) {
        field("status").textContent = message;
    }

    function getActiveModel() {
        return choices.find(choice => choice.provider === preferred.provider && choice.id === preferred.id)
            ?? choices.find(choice => choice.provider === preferred.provider)
            ?? choices[0];
    }

    function getEffort(model) {
        const saved = effortPreferences[model.value];
        return model.efforts.includes(saved) ? saved : (model.defaultEffort ?? model.efforts[0]);
    }

    function render() {
        const model = getActiveModel();
        promptInput.readOnly = busy;
        openTabsInput.disabled = busy;
        modelInput.hidden = !model;
        modelInput.disabled = choices.length < 2 || !!modelCheck;
        modelInput.value = model?.value ?? "";
        modelInput.title = model?.label ?? "";
        effortInput.hidden = !model?.efforts.length;
        effortInput.disabled = model?.efforts.length === 1 || busy || !!modelCheck;
        if (model?.efforts.length) {
            const options = model.efforts.map(level => new Option(EFFORT_LABELS[level], level));
            effortInput.replaceChildren(...options);
            effortInput.value = getEffort(model);
        }
        primaryAction.disabled = !busy && (!!modelCheck || settingsOpening);
        if (busy) renderAction("Stop", "fa-stop");
        else if (modelCheck) renderAction("Checking models…");
        else if (model) renderAction("Apply", "fa-arrow-up");
        else if (!catalog) renderAction("Retry");
        else if (!catalog.openai && !catalog.anthropic) renderAction("Add API key");
        else renderAction("Open Settings");
    }

    function renderAction(label, icon) {
        primaryAction.classList.toggle("ai-integration-icon-button", !!icon);
        primaryAction.setAttribute("aria-label", label);
        primaryAction.title = label === "Apply" ? "Apply (Enter, or Shift+Enter for a new line)" : label;
        actionLabel.textContent = label;
        actionLabel.hidden = !!icon;
        actionIcon.className = icon ? `fa-solid ${icon}` : "fa-solid";
        actionIcon.hidden = !icon;
    }

    function cancelPending(message = "") {
        generation++;
        controller?.abort();
        controller = null;
        busy = false;
        status(message);
        render();
    }

    modelInput.addEventListener("change", () => {
        const model = choices.find(choice => choice.value === modelInput.value);
        if (!model) return;
        preferred = {provider: model.provider, id: model.id};
        cancelPending(busy ? "Generation stopped." : "");
        try {
            saveSetting("aiModel", preferred);
        } catch {
            status("The model choice could not be saved in this browser.");
        }
    });

    effortInput.addEventListener("change", () => {
        const model = getActiveModel();
        if (!model) return;
        const effort = effortInput.value;
        if (!model.efforts.includes(effort)) return;
        if (effort === model.defaultEffort) delete effortPreferences[model.value];
        else effortPreferences[model.value] = effort;
        try {
            saveSetting("aiEfforts", effortPreferences);
        } catch {
            status("The effort choice could not be saved in this browser.");
        }
    });

    function setCatalog(result) {
        catalog = result;
        choices = [];
        const groups = new Map();
        const messages = [];
        if (!catalog) messages.push("Could not check available models.");
        for (const [provider, name] of Object.entries(PROVIDERS)) {
            const entry = catalog?.[provider];
            if (!entry) continue;
            if (entry.errorCode === "provider_auth") {
                messages.push(`${name} rejected this API key or account access when listing models. Showing the default.`);
            } else if (entry.error) {
                messages.push(`Could not check ${name} models. Showing the default.`);
            }
            if (!entry.models.length) {
                messages.push(`No compatible ${name} models are available for this key.`);
                continue;
            }
            for (const model of entry.models) {
                const {id, label} = model;
                const family = model.family || name;
                const efforts = Array.isArray(model.efforts)
                    ? model.efforts.filter(level => typeof level === "string" && Object.hasOwn(EFFORT_LABELS, level)) : [];
                const defaultEffort = efforts.includes(model.defaultEffort) ? model.defaultEffort : null;
                const value = `${provider}:${id}`;
                choices.push({provider, id, label, value, efforts, defaultEffort});
                if (!groups.has(family)) {
                    const group = document.createElement("optgroup");
                    group.label = family;
                    groups.set(family, group);
                }
                groups.get(family).append(new Option(label, value));
            }
        }
        const orderedFamilies = new Set([...MODEL_FAMILIES, ...groups.keys()]);
        modelInput.replaceChildren(...Array.from(orderedFamilies, family => groups.get(family)).filter(Boolean));
        modelsStatus.textContent = messages.join(" ");
    }

    async function refreshSettings() {
        modelCheck?.abort();
        const request = new AbortController();
        modelCheck = request;
        render();
        try {
            const result = await client.models(request.signal);
            if (modelCheck !== request) return;
            const valid = result && Object.keys(PROVIDERS).every(provider => {
                const entry = result[provider];
                return entry === null || (Array.isArray(entry?.models) && entry.models.every(
                    model => typeof model?.id === "string" && typeof model.label === "string"
                        && (model.family === undefined || typeof model.family === "string")));
            });
            setCatalog(valid ? result : null);
        } catch {
            if (modelCheck === request) setCatalog(null);
        } finally {
            if (modelCheck === request) {
                modelCheck = null;
                render();
            }
        }
    }

    function closeSession() {
        modelCheck?.abort();
        modelCheck = null;
        openTabsInput.checked = false;
        cancelPending();
    }

    async function generate(model) {
        const prompt = promptInput.value.trim();
        if (!prompt) {
            status("Enter a prompt first.");
            return;
        }
        cancelPending();
        const ticket = generation;
        const requestController = new AbortController();
        controller = requestController;
        const includeOpenTabs = openTabsInput.checked;
        const selectedEffort = getEffort(model);
        const effort = selectedEffort === model.defaultEffort ? undefined : selectedEffort;
        busy = true;
        status(`Working with ${model.label}…`);
        render();
        try {
            const captured = await captureSource(requestController.signal, includeOpenTabs);
            if (ticket !== generation || requestController.signal.aborted) return;
            let input;
            if (includeOpenTabs) {
                input = {files: readAiFiles(captured?.files)};
            } else {
                if (typeof captured?.source !== "string") throw new Error("Open a Python tab before generating a suggestion.");
                if (new TextEncoder().encode(captured.source).byteLength > MAX_AI_SOURCE_BYTES) {
                    throw new Error("AI accepts Python files up to 64 KiB in UTF-8.");
                }
                input = {source: captured.source};
            }
            const result = await client.generate({provider: model.provider, model: model.id, effort, prompt,
                ...input}, requestController.signal);
            if (ticket !== generation || requestController.signal.aborted) return;
            const edit = includeOpenTabs ? readAiWorkspaceEdit(result, input.files) : readAiEdit(result);
            const message = await applyResult(captured.snapshot, edit, requestController.signal);
            if (ticket === generation && !requestController.signal.aborted) status(message);
        } catch (error) {
            if (ticket === generation && !requestController.signal.aborted) {
                status(String(error.message || "Could not reach the AI endpoint."));
            }
        } finally {
            if (ticket === generation) {
                busy = false;
                if (controller === requestController) controller = null;
                render();
            }
        }
    }

    async function openKeySettings() {
        settingsOpening = true;
        render();
        try { await openSettings(); }
        catch (error) { status(String(error.message || "Could not open Settings.")); }
        finally { settingsOpening = false; render(); }
    }

    primaryAction.addEventListener("click", () => {
        if (busy) cancelPending("Generation stopped.");
        else if (!modelCheck && !settingsOpening) {
            const model = getActiveModel();
            if (model) void generate(model);
            else if (!catalog) void refreshSettings();
            else void openKeySettings();
        }
    });
    promptInput.addEventListener("keydown", event => {
        if (event.key !== "Enter" || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey
                || event.isComposing || event.keyCode === 229 || busy || modelCheck || settingsOpening) return;
        const model = getActiveModel();
        if (!model) return;
        event.preventDefault();
        if (!event.repeat) void generate(model);
    });
    window.addEventListener("pagehide", closeSession);
    render();
    mount(panel, refreshSettings);
    return {refreshSettings, closeSession};
}
