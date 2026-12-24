import {createAiIntegrationPanel} from "./ai-integration.js";
import {setEmbeddedAiHost} from "./embedded-wifi.js";

// The board frame supplies a rectangle relative to its viewport. Keep the hosted UI inside that frame's bounds.
function fitPanelToFrame(rect, frame) {
    if (!rect || !frame?.isConnected) return null;
    const {left, top, width, height} = rect;
    if (![left, top, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null;

    const x = Math.max(0, left);
    const y = Math.max(0, top);
    const clippedWidth = Math.min(frame.clientWidth, left + width) - x;
    const clippedHeight = Math.min(frame.clientHeight, top + height) - y;
    if (clippedWidth <= 0 || clippedHeight <= 0) return null;
    return {left: frame.offsetLeft + x, top: frame.offsetTop + y, width: clippedWidth, height: clippedHeight};
}

export function mountEmbeddedWifiAi(client, keyDialog) {
    const sidebar = document.querySelector(".embedded-wifi-ai");
    sidebar.classList.add("embedded-wifi-ai-positioned");
    let editor = null;
    let frame = null;
    let panelBounds = null;
    let settingsLoaded = false;
    let panel;
    let contentParts;
    const frameObserver = new ResizeObserver(updatePanel);
    const contentObserver = new ResizeObserver(publishPanelHeight);

    function publishPanelHeight() {
        if (!editor || panel.hidden) return;
        // Measure the intrinsic body and feedback, rather than the viewport
        // or its scrollHeight, so the panel shrinks when content clears.
        let height = 0;
        for (const part of contentParts) height += part.getBoundingClientRect().height;
        editor.setPanelHeight(height);
    }

    function updatePanel() {
        const clipped = fitPanelToFrame(panelBounds, frame);
        const opening = panel.hidden && !!clipped;
        sidebar.hidden = panel.hidden = !clipped;
        if (!clipped) return;
        for (const [edge, value] of Object.entries(clipped)) sidebar.style[edge] = `${value}px`;
        if (opening) publishPanelHeight();
        if (!settingsLoaded) {
            settingsLoaded = true;
            ai.refreshSettings();
        }
    }

    async function openSettings() {
        if (!editor) return;
        const settingsEditor = editor;
        await keyDialog.open();
        if (editor === settingsEditor) {
            // The traceback dialog uses these models even when the AI panel is hidden.
            settingsLoaded = true;
            void ai.refreshSettings();
        }
    }

    const ai = createAiIntegrationPanel({
        id: "embedded-wifi-ai-panel",
        client,
        openSettings,
        mount(element) {
            panel = element;
            sidebar.append(panel);
            contentParts = panel.querySelectorAll(".ai-integration-body, .ai-integration-status-bar");
            for (const part of contentParts) contentObserver.observe(part, {box: "border-box"});
        },
        async captureSource(signal, includeOpenTabs) {
            const target = editor;
            if (!target) throw new Error("Connect a Wi-Fi board first.");
            const {snapshot, source, files} = await target.capture(signal, includeOpenTabs);
            const input = includeOpenTabs ? {files} : {source};
            return {...input, snapshot: {target, snapshot}};
        },
        applyResult({target, snapshot}, edit, signal) {
            if (target !== editor) throw new Error("The board changed while the AI was working.");
            return target.apply(snapshot, edit, signal);
        },
        moveHistory(direction, signal) {
            if (!editor) throw new Error("Connect a Wi-Fi board first.");
            return editor.moveHistory(direction, signal);
        },
    });

    setEmbeddedAiHost({
        setEditor(nextEditor, nextFrame = null) {
            ai.closeSession();
            frameObserver.disconnect();
            editor = nextEditor;
            frame = nextFrame;
            panelBounds = null;
            settingsLoaded = false;
            if (!editor) keyDialog.close();
            if (frame) frameObserver.observe(frame);
            updatePanel();
        },
        setPanelBounds(bounds) {
            panelBounds = bounds;
            updatePanel();
        },
        openTracebackExplanation: ai.openTracebackExplanation,
        openSettings,
    });
}
