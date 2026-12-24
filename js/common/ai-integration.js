import {mountAiPanel} from "../layout.js";
import {MAX_AI_SOURCE_BYTES, readAiEdit, readAiEditSummary, readAiExplanation, readAiFiles, readAiTraceback,
    readAiWorkspaceEdit} from "./ai-integration-result.js";
import {loadSetting, saveSetting} from "./utilities.js";
import {AI_PROVIDERS as PROVIDERS, AI_PROVIDER_IDS} from "./ai-providers.js";

// Local development helper. The server uses the provider keys saved in Settings.
const MODEL_FAMILIES = ["Claude Opus", "Claude Fable", "Claude Sonnet", "Claude Haiku", "Claude Mythos", "GPT"];
const EFFORT_LABELS = {
    none: "None", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max",
};
const TRACEBACK_PROMPT = "Explain this CircuitPython traceback and suggest next steps.";

export function createAiIntegrationPanel({
    captureSource, applyResult, moveHistory, openSettings, client, mount = mountAiPanel, id = "ai-page",
}) {
    const style = document.createElement("style");
    style.id = "ai-integration-panel-styles";
    style.textContent = `
        .ai-integration-panel {
            --ai-integration-link-accent: #c7a4f3;
            flex-direction: column; min-width: 0;
            color: var(--editor-text-color, #ddd); background: var(--background-color, #333);
        }
        .theme-light .ai-integration-panel { --ai-integration-link-accent: #64338f; }
        .ai-integration-panel .ai-integration-content { flex: 1 1 auto; min-height: 0; overflow: auto; }
        .ai-integration-panel .ai-integration-body { padding: .65rem; }
        .ai-integration-panel .ai-integration-controls {
            display: flex; flex-wrap: wrap; align-items: center; gap: .25rem; margin-top: .4rem;
        }
        .ai-integration-panel .ai-integration-scope {
            display: inline-flex; align-items: center; gap: .35rem; padding: .25rem .15rem;
            font-size: .875rem; cursor: pointer;
        }
        .ai-integration-panel .ai-integration-scope :disabled { cursor: default; }
        .ai-integration-panel .ai-integration-status { white-space: pre-wrap; overflow-wrap: anywhere; }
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
        .ai-integration-panel [data-field="model-status"]:not(:empty) { margin-top: .4rem; }
        .ai-integration-status-bar {
            display: flex; flex: 0 0 auto; align-items: center; gap: .45rem;
            border-top: 1px solid color-mix(in srgb, currentColor 25%, transparent);
            padding: .3rem .65rem;
        }
        .ai-integration-status-bar[hidden], .ai-integration-status-bar [hidden] { display: none; }
        .ai-integration-feedback { flex: 1; min-width: 0; max-height: 3.5rem; overflow: auto; }
        .ai-integration-feedback p:not(:empty) + p:not(:empty) { margin-top: .2rem; }
        .ai-integration-status-bar .purple-button {
            flex: none; margin: 0 0 0 auto; min-height: 1.8rem; padding: .2rem .5rem; font-size: .875rem;
        }
        .ai-integration-dialog {
            box-sizing: border-box; width: min(36rem, calc(100% - 1rem)); max-height: 85vh;
            padding: 1rem; border: 2px solid #64338f; border-radius: 5px;
            color: var(--editor-text-color, #ddd); background: var(--background-color, #333);
        }
        .ai-integration-dialog::backdrop { background: rgba(0, 0, 0, .65); }
        .ai-integration-dialog h2 { margin: 0 0 .75rem; font-size: 1.25rem; }
        .ai-integration-dialog .ai-integration-dialog-actions { display: flex; flex-wrap: wrap; gap: .5rem; }
        .ai-integration-dialog .ai-integration-dialog-actions button { min-height: 2.75rem; margin: 0; }
        .ai-integration-dialog .ai-integration-dialog-actions [hidden] { display: none; }
        .ai-integration-history-dialog ol { max-height: 50vh; overflow: auto; padding-inline-start: 1.5rem; }
        .ai-integration-history-dialog li, .ai-integration-history-dialog p { overflow-wrap: anywhere; white-space: pre-wrap; }
        .ai-integration-history-dialog li + li { margin-top: .35rem; }
        .ai-integration-history-dialog p:empty { margin: 0; }
        .ai-traceback-explanation summary { cursor: pointer; }
        .ai-traceback-explanation p, .ai-traceback-explanation pre { white-space: pre-wrap; overflow-wrap: anywhere; }
        .ai-traceback-explanation pre { margin: .5rem 0 0; max-height: min(9rem, 25vh); overflow: auto; }
        @media (max-width: 767px) {
            .ai-integration-panel .ai-integration-body { padding: .5rem; }
            .ai-integration-panel textarea { height: 3.5rem; }
        }
        @media (pointer: coarse) {
            .ai-integration-status-bar .purple-button { min-height: 2.75rem; }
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
            <div class="ai-integration-body">
                <textarea data-field="prompt" rows="3" aria-label="Describe a code change"
                    placeholder="Describe a code change…"></textarea>
                <div class="ai-integration-controls">
                    <select class="ai-integration-choice" data-field="model" aria-label="Model" hidden></select>
                    <select class="ai-integration-choice" data-field="effort" aria-label="Effort" hidden></select>
                    <label class="ai-integration-scope">
                        <input type="checkbox" data-field="open-tabs"> Include open Python tab contents
                    </label>
                    <button class="purple-button" data-action="primary" type="button">
                        <i class="fa-solid" data-field="action-icon" aria-hidden="true" hidden></i>
                        <span data-field="action-label">Apply</span>
                    </button>
                </div>
                <p data-field="model-status" role="status"></p>
            </div>
        </div>
        <div class="ai-integration-status-bar" hidden>
            <div class="ai-integration-feedback">
                <p class="ai-integration-status" data-field="status" role="status"></p>
                <p class="ai-integration-status" data-field="summary" role="status" hidden></p>
            </div>
            <button class="purple-button" type="button" data-action="open-ai-history" aria-haspopup="dialog"
                aria-controls="${id}-history" hidden>History</button>
        </div>
    `;
    const field = name => panel.querySelector(`[data-field="${name}"]`);
    const content = panel.querySelector(".ai-integration-content");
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
    const editStatus = field("status");
    const editSummary = field("summary");
    const statusBar = panel.querySelector(".ai-integration-status-bar");
    const feedback = panel.querySelector(".ai-integration-feedback");
    const historyButton = panel.querySelector('[data-action="open-ai-history"]');

    const historyDialog = document.createElement("dialog");
    historyDialog.id = `${id}-history`;
    historyDialog.className = "ai-integration-dialog ai-integration-history-dialog";
    historyDialog.dataset.field = "history";
    historyDialog.setAttribute("aria-labelledby", `${id}-history-title`);
    historyDialog.innerHTML = `
        <h2 id="${id}-history-title">AI edit history</h2>
        <ol data-field="history-entries" tabindex="0"></ol>
        <p data-field="history-status" role="status"></p>
        <div class="ai-integration-dialog-actions">
            <button type="button" class="purple-button" data-action="undo-ai-edit" aria-label="Undo AI edit">Undo</button>
            <button type="button" class="purple-button" data-action="redo-ai-edit" aria-label="Redo AI edit">Redo</button>
            <button type="button" class="purple-button" data-action="close-ai-history" autofocus>Close</button>
        </div>
    `;
    document.body.append(historyDialog);
    const historyEntries = historyDialog.querySelector('[data-field="history-entries"]');
    const historyStatus = historyDialog.querySelector('[data-field="history-status"]');
    const undoEdit = historyDialog.querySelector('[data-action="undo-ai-edit"]');
    const redoEdit = historyDialog.querySelector('[data-action="redo-ai-edit"]');
    const closeHistory = historyDialog.querySelector('[data-action="close-ai-history"]');

    const tracebackDialog = document.createElement("dialog");
    tracebackDialog.className = "ai-integration-dialog ai-traceback-explanation";
    tracebackDialog.setAttribute("aria-labelledby", `${id}-traceback-title`);
    tracebackDialog.innerHTML = `
        <h2 id="${id}-traceback-title">Explain this traceback</h2>
        <details>
            <summary>Serial traceback</summary>
            <pre data-field="traceback-text"></pre>
        </details>
        <p data-field="status" role="status"></p>
        <div class="ai-integration-dialog-actions">
            <button class="purple-button" type="button" data-action="explain">Explain</button>
            <button class="purple-button" type="button" data-action="settings" hidden>API Keys</button>
            <button class="purple-button" type="button" data-action="close" autofocus>Close</button>
        </div>
    `;
    document.body.append(tracebackDialog);
    const dialogTraceback = tracebackDialog.querySelector('[data-field="traceback-text"]');
    const dialogStatus = tracebackDialog.querySelector('[data-field="status"]');
    const dialogExplain = tracebackDialog.querySelector('[data-action="explain"]');
    const dialogSettings = tracebackDialog.querySelector('[data-action="settings"]');
    const dialogClose = tracebackDialog.querySelector('[data-action="close"]');
    let explanation = null;

    let preferred = {provider: "openai", id: null};
    try {
        const savedModel = loadSetting("aiModel", null);
        if (Object.hasOwn(PROVIDERS, savedModel?.provider) && typeof savedModel.id === "string") {
            preferred = savedModel;
        } else {
            const savedProvider = loadSetting("aiProvider", "openai");
            if (Object.hasOwn(PROVIDERS, savedProvider)) preferred.provider = savedProvider;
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
    let history = {entries: [], position: 0};
    let historyRequest = null;
    const historySummaries = new Map();

    function updateStatusBar() {
        statusBar.hidden = historyButton.hidden && !editStatus.textContent && editSummary.hidden;
    }

    function status(message) {
        editStatus.textContent = message;
        feedback.scrollTop = 0;
        updateStatusBar();
        if (busy) {
            const clipped = primaryAction.getBoundingClientRect().bottom - content.getBoundingClientRect().bottom;
            if (clipped > 0) content.scrollTop += clipped;
        }
    }

    function setSummary(message = "") {
        editSummary.hidden = !message;
        editSummary.textContent = message;
        updateStatusBar();
    }

    function updateHistory(nextHistory, entryId, summary) {
        if (!moveHistory || !nextHistory) return;
        history = nextHistory;
        const retained = new Set(history.entries.map(entry => entry.id));
        for (const id of historySummaries.keys()) {
            if (!retained.has(id)) historySummaries.delete(id);
        }
        if (summary && retained.has(entryId)) historySummaries.set(entryId, summary);
        historyEntries.replaceChildren(...history.entries.map(({id, message}, index) => {
            const item = document.createElement("li");
            const undone = index >= history.position;
            item.dataset.entryId = id;
            item.toggleAttribute("data-undone", undone);
            item.textContent = historySummaries.get(id) || message;
            if (undone) item.textContent += " (Undone)";
            return item;
        }));
        historyButton.hidden = history.entries.length === 0;
        if (historyButton.hidden && historyDialog.open) historyDialog.close();
        updateStatusBar();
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

    function modelRequest(model, prompt) {
        const selectedEffort = getEffort(model);
        const effort = selectedEffort === model.defaultEffort ? undefined : selectedEffort;
        return {provider: model.provider, model: model.id, effort, prompt};
    }

    function render() {
        const model = getActiveModel();
        const movingHistory = !!historyRequest;
        promptInput.readOnly = busy || movingHistory;
        openTabsInput.disabled = busy || movingHistory;
        modelInput.hidden = !model;
        modelInput.disabled = choices.length < 2 || !!modelCheck || movingHistory;
        modelInput.value = model?.value ?? "";
        modelInput.title = model?.label ?? "";
        effortInput.hidden = !model?.efforts.length;
        effortInput.disabled = model?.efforts.length === 1 || busy || !!modelCheck || movingHistory;
        if (model?.efforts.length) {
            const options = model.efforts.map(level => new Option(EFFORT_LABELS[level], level));
            effortInput.replaceChildren(...options);
            effortInput.value = getEffort(model);
        }
        primaryAction.disabled = movingHistory || (!busy && (!!modelCheck || settingsOpening));
        if (busy) renderAction("Stop", "fa-stop");
        else if (modelCheck) renderAction("Checking models…");
        else if (model) renderAction("Apply", "fa-arrow-up");
        else if (!catalog) renderAction("Retry");
        else if (catalog.keysLocked) renderAction("Unlock API Keys");
        else if (AI_PROVIDER_IDS.every(provider => !catalog[provider])) renderAction("Add API key");
        else renderAction("API Keys");
        historyButton.disabled = busy || settingsOpening;
        undoEdit.disabled = busy || movingHistory || history.position === 0;
        redoEdit.disabled = busy || movingHistory || history.position === history.entries.length;
        renderTracebackExplanation();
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
        if (busy) setSummary();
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
        else if (catalog.keysLocked) messages.push("Unlock your saved API keys to use AI.");
        for (const [provider, name] of Object.entries(PROVIDERS)) {
            const entry = catalog?.[provider];
            if (!entry) continue;
            const fallback = entry.models.length ? " Showing the default." : "";
            if (entry.errorCode === "provider_auth") {
                messages.push(`${name} rejected this API key or account access when listing models.${fallback}`);
            } else if (entry.error) {
                messages.push(`Could not check ${name} models.${fallback}`);
            }
            if (!entry.models.length) {
                if (!entry.error && !entry.errorCode) messages.push(`No compatible ${name} models are available for this key.`);
                continue;
            }
            for (const model of entry.models) {
                const {id, label} = model;
                const family = model.family || name;
                const efforts = provider !== "ollama" && Array.isArray(model.efforts)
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

    async function refreshSettings(signal) {
        modelCheck?.abort();
        const request = new AbortController();
        modelCheck = request;
        const requestSignal = signal ? AbortSignal.any([request.signal, signal]) : request.signal;
        render();
        try {
            const result = await client.models(requestSignal);
            if (modelCheck !== request || requestSignal.aborted) return;
            const valid = result && AI_PROVIDER_IDS.every(provider => {
                const entry = result[provider];
                return (provider === "ollama" && !Object.hasOwn(result, provider))
                    || entry === null || (Array.isArray(entry?.models) && entry.models.every(
                    model => typeof model?.id === "string" && typeof model.label === "string"
                        && (model.family === undefined || typeof model.family === "string")));
            });
            setCatalog(valid ? {...result, ollama: result.ollama ?? null} : null);
        } catch {
            if (modelCheck === request && !requestSignal.aborted) setCatalog(null);
        } finally {
            if (modelCheck === request) {
                modelCheck = null;
                render();
            }
        }
    }

    function renderTracebackExplanation() {
        if (!explanation || !tracebackDialog.open) return;
        const model = getActiveModel();
        const running = !!explanation.controller;
        const waiting = !!modelCheck || running;
        const unavailable = !!catalog && !model;
        const hasResult = !!explanation.result;
        dialogExplain.hidden = hasResult || (!waiting && unavailable);
        dialogExplain.disabled = waiting;
        dialogExplain.textContent = explanation.error ? "Retry" : "Explain";
        dialogSettings.hidden = waiting || hasResult || (!!model && !explanation.error);
        dialogClose.textContent = running ? "Cancel" : "Close";

        let message = explanation.result || explanation.error;
        if (!hasResult && modelCheck) message = "Checking models…";
        else if (!hasResult && running) message = "Explaining the traceback…";
        else if (!message && model) message = `Send this traceback to ${model.label} for an explanation.`;
        else if (!message && unavailable) {
            message = modelsStatus.textContent || "Add an API key in Settings to explain this traceback.";
        } else if (!message) {
            message = modelsStatus.textContent || "Select Explain to check available models and request an explanation.";
        }
        if (dialogStatus.textContent !== message) dialogStatus.textContent = message;
    }

    function openTracebackExplanation(text) {
        if (explanation) return false;
        let traceback;
        try {
            traceback = readAiTraceback(text);
        } catch (error) {
            status(error.message);
            return false;
        }
        explanation = {text: traceback, controller: null, result: null, error: ""};
        dialogTraceback.textContent = traceback;
        dialogTraceback.closest("details").open = true;
        tracebackDialog.showModal();
        renderTracebackExplanation();
        return true;
    }

    function closeTracebackExplanation() {
        explanation?.controller?.abort();
        explanation = null;
        if (tracebackDialog.open) tracebackDialog.close();
        dialogTraceback.textContent = "";
        dialogStatus.textContent = "";
    }

    dialogExplain.addEventListener("click", async () => {
        const current = explanation;
        if (!current || current.controller || modelCheck) return;
        const request = new AbortController();
        current.controller = request;
        current.error = "";
        renderTracebackExplanation();
        try {
            if (!catalog) await refreshSettings(request.signal);
            if (explanation !== current || request.signal.aborted) return;
            const model = getActiveModel();
            if (model) {
                const input = {...modelRequest(model, TRACEBACK_PROMPT), traceback: current.text};
                const result = await client.generate(input, request.signal);
                current.result = readAiExplanation(result);
            }
        } catch (error) {
            if (!request.signal.aborted) current.error = String(error.message || "Could not reach the AI endpoint.");
        } finally {
            current.controller = null;
            if (explanation === current) {
                renderTracebackExplanation();
                if (current.result) dialogClose.focus();
            }
        }
    });

    dialogSettings.addEventListener("click", async () => {
        const current = explanation;
        if (!current || current.controller) return;
        current.error = "";
        tracebackDialog.close();
        try {
            await openSettings();
        } catch (error) {
            current.error = String(error.message || "Could not open API key settings.");
        }
        if (explanation !== current) return;
        tracebackDialog.showModal();
        renderTracebackExplanation();
        if (!modelCheck && !current.error) void refreshSettings();
    });

    dialogClose.addEventListener("click", closeTracebackExplanation);
    tracebackDialog.addEventListener("cancel", event => {
        event.preventDefault();
        closeTracebackExplanation();
    });

    function clearEditHistory() {
        historyRequest?.abort();
        historyRequest = null;
        updateHistory({entries: [], position: 0});
        historyStatus.textContent = "";
        setSummary();
        if (!busy) status("");
        render();
    }

    function closeSession() {
        modelCheck?.abort();
        modelCheck = null;
        closeTracebackExplanation();
        openTabsInput.checked = false;
        clearEditHistory();
        cancelPending();
    }

    async function generate(model) {
        const prompt = promptInput.value.trim();
        if (!prompt) {
            status("Enter a prompt first.");
            return;
        }
        cancelPending();
        setSummary();
        historyStatus.textContent = "";
        const ticket = generation;
        const requestController = new AbortController();
        controller = requestController;
        const includeOpenTabs = openTabsInput.checked;
        const request = modelRequest(model, prompt);
        busy = true;
        render();
        status(includeOpenTabs ? "Reading open Python tabs…" : "Reading the active Python tab…");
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
            status(`Waiting for ${model.label}…`);
            const pending = client.generate({...request, ...input, includeSummary: true}, requestController.signal);
            promptInput.value = "";
            const result = await pending;
            if (ticket !== generation || requestController.signal.aborted) return;
            const {summary, ...rawEdit} = result ?? {};
            const edit = includeOpenTabs ? readAiWorkspaceEdit(rawEdit, input.files) : readAiEdit(rawEdit);
            const summaryText = readAiEditSummary({summary});
            status("Applying changes…");
            const outcome = await applyResult(captured.snapshot, edit, requestController.signal);
            if (ticket !== generation || requestController.signal.aborted) return;
            status(typeof outcome === "string" ? outcome : outcome?.message ?? "");
            const changed = outcome?.changed === true;
            if (changed) setSummary(summaryText);
            updateHistory(outcome?.history, outcome?.entryId, changed ? summaryText : "");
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

    function showHistoryStatus(message) {
        historyStatus.textContent = message;
        status(message);
    }

    async function moveEditHistory(direction, action, otherAction) {
        if (action.disabled || !moveHistory) return;
        const restoreFocus = document.activeElement === action;
        const request = new AbortController();
        historyRequest = request;
        setSummary();
        showHistoryStatus(direction === "undo" ? "Undoing AI edit…" : "Redoing AI edit…");
        render();
        try {
            const outcome = await moveHistory(direction, request.signal);
            if (historyRequest !== request || request.signal.aborted) return;
            updateHistory(outcome?.history);
            showHistoryStatus(outcome?.message ?? "");
        } catch (error) {
            if (historyRequest === request && !request.signal.aborted) {
                showHistoryStatus(String(error.message || "Could not change the AI edit history."));
            }
        } finally {
            if (historyRequest === request) {
                historyRequest = null;
                render();
                if (historyDialog.open && restoreFocus && document.activeElement === document.body) {
                    (action.disabled ? otherAction : action).focus({preventScroll: true});
                }
            }
        }
    }

    historyButton.addEventListener("click", () => {
        if (!historyDialog.open && history.entries.length) historyDialog.showModal();
    });
    closeHistory.addEventListener("click", () => historyDialog.close());
    undoEdit.addEventListener("click", () => void moveEditHistory("undo", undoEdit, redoEdit));
    redoEdit.addEventListener("click", () => void moveEditHistory("redo", redoEdit, undoEdit));

    async function openKeySettings() {
        settingsOpening = true;
        render();
        try { await openSettings(); }
        catch (error) { status(String(error.message || "Could not open API key settings.")); }
        finally { settingsOpening = false; render(); }
    }

    primaryAction.addEventListener("click", () => {
        if (historyRequest) return;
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
                || event.isComposing || event.keyCode === 229 || busy || historyRequest || modelCheck || settingsOpening) return;
        const model = getActiveModel();
        if (!model) return;
        event.preventDefault();
        if (!event.repeat) void generate(model);
    });
    window.addEventListener("pagehide", closeSession);
    render();
    mount(panel, refreshSettings);
    return {refreshSettings, closeSession, clearEditHistory, openTracebackExplanation};
}
