import {MAX_AI_SOURCE_BYTES, readAiEdit, readAiFiles, readAiTraceback, readAiWorkspaceEdit} from "./ai-integration-result.js";

export const CONNECT_EMBEDDED_AI = "circuitpython:connect-embedded-ai";
const MAX_PANEL_HEIGHT = 4096;

// Each port belongs to one board document. Provider requests stay in the hosted page.
export function connectEmbeddedAiEditor(port, {onPanelBounds, onTracebackExplain} = {}) {
    let closed = false;
    let panelHeight;
    const pending = new Map();
    port.onmessage = ({data}) => {
        if (closed) return;
        if (data?.type === "traceback-explain") {
            let text;
            try {
                text = readAiTraceback(data.traceback);
            } catch {
                return;
            }
            // The board can open a review dialog. Only a hosted control can submit the request.
            onTracebackExplain?.(text);
            return;
        }
        if (data?.type !== "panel-bounds") {
            pending.get(data?.id)?.(data);
            return;
        }
        const {bounds} = data;
        if (bounds === null) {
            onPanelBounds?.(null);
            return;
        }
        const {left, top, width, height} = bounds ?? {};
        if ([left, top, width, height].every(Number.isFinite) && width > 0 && height > 0) {
            onPanelBounds?.({left, top, width, height});
        }
    };

    function request(type, body, signal) {
        signal.throwIfAborted();
        if (closed) throw new Error("The board editor has closed.");
        const id = crypto.randomUUID();
        return new Promise((resolve, reject) => {
            function finish({value, error}) {
                pending.delete(id);
                signal.removeEventListener("abort", cancel);
                if (error) reject(new Error(error));
                else resolve(value);
            }
            function cancel() {
                port.postMessage({type: "cancel", id});
                finish({error: signal.reason?.name === "TimeoutError"
                    ? "The board editor did not respond to AI." : "The AI edit was canceled."});
            }
            pending.set(id, finish);
            signal.addEventListener("abort", cancel, {once: true});
            port.postMessage({type, id, ...body});
        });
    }

    return {
        capture(signal, includeOpenTabs = false) {
            return request("capture", {includeOpenTabs}, AbortSignal.any([signal, AbortSignal.timeout(5000)]));
        },
        apply(snapshot, edit, signal) {
            return request("apply", {snapshot, edit, reportOutcome: true}, signal);
        },
        moveHistory(direction, signal) {
            return request("move-history", {direction}, AbortSignal.any([signal, AbortSignal.timeout(5000)]));
        },
        setPanelHeight(height) {
            if (closed || !Number.isFinite(height) || height <= 0) return;
            const boundedHeight = Math.min(MAX_PANEL_HEIGHT, Math.ceil(height));
            if (panelHeight === boundedHeight) return;
            panelHeight = boundedHeight;
            port.postMessage({type: "panel-height", height: boundedHeight});
        },
        close() {
            if (closed) return;
            closed = true;
            for (const finish of pending.values()) finish({error: "The board editor has closed."});
            port.postMessage({type: "close"});
            port.close();
        },
    };
}

export function serveEmbeddedAiEditor(port, {captureSource, applyResult, moveHistory}, {onClose, onPanelHeight} = {}) {
    let captured = null;
    let applying = null;
    let closed = false;

    function close() {
        if (closed) return;
        closed = true;
        captured = null;
        applying?.controller.abort();
        onClose?.();
        port.close();
    }

    port.onmessage = async ({data}) => {
        if (data?.type === "close") {
            close();
            return;
        }
        if (data?.type === "panel-height") {
            const {height} = data;
            if (Number.isInteger(height) && height > 0 && height <= MAX_PANEL_HEIGHT) onPanelHeight?.(height);
            return;
        }
        if (typeof data?.id !== "string") return;
        const {id, type} = data;
        if (type === "cancel") {
            if (captured?.id === id) captured = null;
            if (applying?.id === id) applying.controller.abort();
            return;
        }

        try {
            if (type === "capture") {
                const includeOpenTabs = data.includeOpenTabs === true;
                const {source, files, snapshot} = captureSource(includeOpenTabs);
                let input;
                if (includeOpenTabs) {
                    input = {files: readAiFiles(files)};
                } else {
                    if (typeof source !== "string") throw new Error("Open a Python tab before generating a suggestion.");
                    if (new TextEncoder().encode(source).byteLength > MAX_AI_SOURCE_BYTES) {
                        throw new Error("AI accepts Python files up to 64 KiB in UTF-8.");
                    }
                    input = {source};
                }
                captured = {id, snapshot, files: input.files};
                port.postMessage({id, value: {...input, snapshot: id}});
            } else if (type === "move-history") {
                if (!moveHistory) throw new Error("This board editor does not support AI edit history.");
                if (applying) throw new Error("Wait for the current AI edit to finish.");
                captured = null;
                port.postMessage({id, value: moveHistory(data.direction)});
            } else if (type === "apply") {
                if (!captured || captured.id !== data.snapshot) {
                    throw new Error("The board editor changed. Select Apply again to use the current code.");
                }
                const {snapshot, files} = captured;
                captured = null;
                applying?.controller.abort();
                const edit = {id, controller: new AbortController()};
                applying = edit;
                try {
                    const result = files ? readAiWorkspaceEdit(data.edit, files) : readAiEdit(data.edit);
                    const outcome = await applyResult(snapshot, result, edit.controller.signal);
                    if (edit.controller.signal.aborted) return;
                    // Older hosted editors expect only the status message.
                    const value = data.reportOutcome === true || typeof outcome === "string"
                        ? outcome : outcome.message;
                    port.postMessage({id, value});
                } finally {
                    if (applying === edit) applying = null;
                }
            }
        } catch (error) {
            port.postMessage({id, error: String(error?.message || "The board editor could not complete the AI edit.")});
        }
    };

    return close;
}
