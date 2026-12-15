import {createAiIntegrationPanel} from "./ai-integration.js";
import {mountAiIntegrationSettings} from "./ai-integration-settings.js";
import {setEmbeddedAiHost} from "./embedded-wifi.js";

export function mountEmbeddedWifiAi(client, hosted) {
    const sidebar = document.querySelector(".embedded-wifi-ai");
    const toggle = sidebar.querySelector(".embedded-wifi-ai-toggle");
    const keys = sidebar.querySelector(".embedded-wifi-ai-keys");
    const keyDialog = document.querySelector(".embedded-wifi-ai-settings");
    const keySettings = keyDialog.querySelector(".embedded-wifi-ai-settings-content");
    let editor = null;
    let panel;

    function openSettings() {
        if (!editor || keyDialog.open) return;
        const cleanup = mountAiIntegrationSettings(keySettings, client, hosted);
        keyDialog.showModal();
        return new Promise(resolve => keyDialog.addEventListener("close", () => {
            cleanup();
            if (editor && !panel.hidden) ai.refreshSettings();
            resolve();
        }, {once: true}));
    }

    const ai = createAiIntegrationPanel({
        id: "embedded-wifi-ai-panel",
        client,
        openSettings,
        mount(element) {
            panel = element;
            sidebar.append(panel);
        },
        async captureSource(signal) {
            const target = editor;
            if (!target) throw new Error("Connect a Wi-Fi board first.");
            const {source, snapshot} = await target.capture(signal);
            return {source, snapshot: {target, snapshot}};
        },
        applyResult({target, snapshot}, edit, signal) {
            if (target !== editor) throw new Error("The board changed while the AI was working.");
            return target.apply(snapshot, edit, signal);
        },
    });

    toggle.onclick = () => {
        panel.hidden = true;
        sidebar.hidden = true;
    };
    keys.onclick = openSettings;
    setEmbeddedAiHost({
        setEditor(nextEditor) {
            ai.closeSession();
            editor = nextEditor;
            sidebar.hidden = !editor || panel.hidden;
            if (!editor && keyDialog.open) keyDialog.close();
            if (editor && !panel.hidden) ai.refreshSettings();
        },
        showPanel() {
            if (!panel.hidden) return;
            panel.hidden = false;
            sidebar.hidden = false;
            ai.refreshSettings();
        },
        openSettings,
    });
}
