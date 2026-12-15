import {MAX_AI_SOURCE_BYTES, readAiEdit} from "./ai-integration-result.js";

export const CONNECT_EMBEDDED_AI = "circuitpython:connect-embedded-ai";

// Each port belongs to one board document. It carries source and edits only.
export function connectEmbeddedAiEditor(port) {
    let closed = false;
    const pending = new Map();
    port.onmessage = ({data}) => pending.get(data?.id)?.(data);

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
        capture(signal) {
            return request("capture", {}, AbortSignal.any([signal, AbortSignal.timeout(5000)]));
        },
        apply(snapshot, edit, signal) {
            return request("apply", {snapshot, edit}, signal);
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

export function serveEmbeddedAiEditor(port, {captureSource, applyResult}) {
    let captured = null;
    let applying = null;

    function close() {
        captured = null;
        applying?.controller.abort();
        port.close();
    }

    port.onmessage = async ({data}) => {
        if (data?.type === "close") {
            close();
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
                const {source, snapshot} = captureSource();
                if (new TextEncoder().encode(source).byteLength > MAX_AI_SOURCE_BYTES) {
                    throw new Error("AI accepts Python files up to 64 KiB in UTF-8.");
                }
                captured = {id, snapshot};
                port.postMessage({id, value: {source, snapshot: id}});
            } else if (type === "apply") {
                if (!captured || captured.id !== data.snapshot) {
                    throw new Error("The board editor changed. Select Apply again to use the current code.");
                }
                const {snapshot} = captured;
                captured = null;
                applying?.controller.abort();
                const edit = {id, controller: new AbortController()};
                applying = edit;
                try {
                    const value = await applyResult(snapshot, readAiEdit(data.edit), edit.controller.signal);
                    if (!edit.controller.signal.aborted) port.postMessage({id, value});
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
