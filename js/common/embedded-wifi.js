import {CONNECT_EMBEDDED_AI, connectEmbeddedAiEditor, serveEmbeddedAiEditor} from "./embedded-ai-editor.js";

const EDITOR_READY = "circuitpython:embedded-editor-ready";
const CHECK_EDITOR = "circuitpython:check-embedded-editor";
const CHANGE_CONNECTION = "circuitpython:change-connection";
const SHOW_EMBEDDED_AI = "circuitpython:show-embedded-ai";
const OPEN_EMBEDDED_AI_SETTINGS = "circuitpython:open-embedded-ai-settings";
let embeddedAiHost = null;

function setEmbeddedAiHost(host) {
    embeddedAiHost = host;
}

function parseBoardAddress(value, allowGenericHost) {
    let url;
    try {
        const address = value.trim();
        url = new URL(address.includes("://") ? address : `http://${address}`);
    } catch {
        return null;
    }
    if (url.protocol !== "http:" || url.username || url.password || url.search || url.hash
            || !["/", "/code", "/code/"].includes(url.pathname)) return null;

    const host = url.hostname;
    if (host.endsWith(".local") && (allowGenericHost || host !== "circuitpython.local")) return url;
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(host)) return null;

    const [first, second] = host.split(".").map(Number);
    const isPrivate = first === 10 || (first === 172 && second >= 16 && second <= 31)
        || (first === 192 && second === 168) || (first === 169 && second === 254);
    return isPrivate ? url : null;
}

function showBoard(board, chooseConnection) {
    const dialog = document.getElementById("embedded-wifi");
    const signIn = dialog.querySelector(".embedded-wifi-sign-in");
    const toolbar = dialog.querySelector(".embedded-wifi-toolbar");
    const login = dialog.querySelector(".embedded-wifi-login");
    const open = dialog.querySelector(".embedded-wifi-open");
    const change = dialog.querySelector(".embedded-wifi-change");
    const workspace = dialog.querySelector(".embedded-wifi-workspace");
    const frame = document.createElement("iframe");
    const session = new AbortController();
    frame.allow = "local-network; loopback-network";
    frame.setAttribute("sandbox", "allow-same-origin allow-forms allow-modals allow-downloads allow-popups");

    dialog.querySelector("#embedded-wifi-address").textContent = board.host;
    signIn.hidden = false;
    workspace.hidden = true;
    toolbar.hidden = true;
    toolbar.classList.remove("embedded-wifi-opening");
    login.textContent = "Once the board page opens, continue to the editor.";
    open.hidden = false;
    open.disabled = true;
    let editorOpened = false;
    let editorLoaded = false;
    let editorReadyTimer;
    let aiEditor = null;

    function closeAiEditor() {
        if (!aiEditor) return;
        aiEditor.close();
        aiEditor = null;
        embeddedAiHost.setEditor(null);
    }

    signIn.querySelector(".embedded-wifi-sign-in-start").onclick = () => {
        signIn.hidden = true;
        toolbar.hidden = false;
        frame.title = "Board sign-in";
        // Use the stock password challenge without starting its serial socket.
        frame.src = new URL("/cp/serial/", board).href;
        workspace.hidden = false;
        workspace.prepend(frame);
    };

    function waitForEditor() {
        toolbar.hidden = false;
        toolbar.classList.add("embedded-wifi-opening");
        frame.style.visibility = "hidden";
        login.textContent = "Opening the board editor…";
        clearTimeout(editorReadyTimer);
        editorReadyTimer = setTimeout(() => {
            login.textContent = "The board editor hasn’t finished opening. Use Change to return to connection options.";
        }, 8000);
    }

    open.onclick = () => {
        editorOpened = true;
        open.hidden = true;
        waitForEditor();
        frame.title = "Board editor";
        frame.sandbox.add("allow-scripts");
        const editorUrl = new URL("/code/", board);
        editorUrl.hash = new URLSearchParams({"embedded-parent": location.origin}).toString();
        frame.src = editorUrl.href;
        change.focus();
    };

    function closeBoard(switchWorkflow) {
        if (editorOpened && toolbar.hidden && !window.confirm("Save any edits in the board editor before switching. Close the board editor?")) return;
        clearTimeout(editorReadyTimer);
        closeAiEditor();
        session.abort();
        frame.remove();
        dialog.close();
        if (switchWorkflow) chooseConnection?.();
    }
    change.onclick = () => closeBoard(true);
    signIn.querySelector(".embedded-wifi-sign-in-change").onclick = change.onclick;
    dialog.oncancel = event => {
        event.preventDefault();
        closeBoard(false);
    };
    window.addEventListener("message", event => {
        if (!editorOpened || event.origin !== board.origin || event.source !== frame.contentWindow) return;
        if (event.data === EDITOR_READY || event.data?.type === EDITOR_READY) {
            if (!editorLoaded) return;
            clearTimeout(editorReadyTimer);
            if (embeddedAiHost && !event.data?.supportsHostedAi) {
                login.textContent = "Hosted AI is unavailable in this board editor build. Use Change to return to connection options.";
                return;
            }
            toolbar.hidden = true;
            frame.style.visibility = "";
            if (embeddedAiHost && !aiEditor) {
                const channel = new MessageChannel();
                aiEditor = connectEmbeddedAiEditor(channel.port1);
                frame.contentWindow.postMessage(CONNECT_EMBEDDED_AI, board.origin, [channel.port2]);
                embeddedAiHost.setEditor(aiEditor);
            }
        } else if (event.data === CHANGE_CONNECTION) {
            closeBoard(true);
        } else if (aiEditor && event.data === SHOW_EMBEDDED_AI) {
            embeddedAiHost.showPanel();
        } else if (aiEditor && event.data === OPEN_EMBEDDED_AI_SETTINGS) {
            embeddedAiHost.openSettings();
        }
    }, {signal: session.signal});
    frame.addEventListener("load", () => {
        if (editorOpened) {
            closeAiEditor();
            waitForEditor();
            editorLoaded = true;
            frame.contentWindow.postMessage(CHECK_EDITOR, board.origin);
        } else {
            open.disabled = false;
            open.focus();
        }
    });

    dialog.showModal();
}

function wireEmbeddedFooter(aiCommands) {
    if (window.parent === window) return;
    const value = new URLSearchParams(location.hash.slice(1)).get("embedded-parent");
    if (!value || !URL.canParse(value)) return;
    const parent = new URL(value);
    if (parent.origin !== value || parent.protocol !== "https:"
            || !["code.circuitpython.org", "code-beta.circuitpython.org", "localhost", "127.0.0.1"].includes(parent.hostname)) return;

    const footer = document.getElementById("footer-bar");
    const change = footer?.querySelector(".connection-change");
    if (!change?.hidden) return;
    let stopAiEditor;
    let aiButton;
    const announceReady = () => window.parent.postMessage({type: EDITOR_READY, supportsHostedAi: Boolean(aiCommands)}, parent.origin);
    window.addEventListener("message", event => {
        if (event.source !== window.parent || event.origin !== parent.origin) return;
        if (event.data === CHECK_EDITOR) {
            announceReady();
        } else if (aiCommands && event.data === CONNECT_EMBEDDED_AI && event.ports.length === 1) {
            stopAiEditor?.();
            stopAiEditor = serveEmbeddedAiEditor(event.ports[0], aiCommands);
            if (!aiButton) {
                aiButton = document.createElement("button");
                aiButton.type = "button";
                aiButton.className = "mode-button embedded-wifi-ai-button";
                aiButton.textContent = "AI";
                aiButton.title = "Open the hosted AI panel";
                aiButton.onclick = () => window.parent.postMessage(SHOW_EMBEDDED_AI, parent.origin);
                footer.querySelector("#btn-mode-editor").after(aiButton);
                aiCommands.mountControls(() => window.parent.postMessage(OPEN_EMBEDDED_AI_SETTINGS, parent.origin));
            }
        }
    });
    window.addEventListener("pagehide", () => stopAiEditor?.());
    change.onclick = () => window.parent.postMessage(CHANGE_CONNECTION, parent.origin);
    footer.classList.add("has-embedded-wifi");
    change.hidden = false;
    announceReady();
}

function embeddedWifiEnabled() {
    return window.top === window && location.protocol === "https:"
        && new URLSearchParams(location.search).has("embedded-wifi");
}

function wireEmbeddedWifi(modal, closeConnectDialog, chooseConnection) {
    if (!embeddedWifiEnabled()) return;

    const options = modal.querySelector(".embedded-wifi-options");
    const setup = options.querySelector(".embedded-wifi-setup");
    setup.append(...modal.querySelectorAll("#web-instructions > .step"));
    options.hidden = false;
    const form = modal.querySelector(".embedded-wifi-form");
    const input = form.elements.namedItem("board-address");
    const error = form.querySelector(".embedded-wifi-error");
    input.addEventListener("input", () => { error.textContent = ""; });
    form.addEventListener("submit", event => {
        event.preventDefault();
        const direct = event.submitter?.value === "board-page";
        const address = direct && !input.value.trim() ? "circuitpython.local" : input.value;
        const board = parseBoardAddress(address, direct);
        if (!board) {
            error.textContent = "Enter the board's private IP address or unique .local name.";
            input.focus();
            return;
        }
        closeConnectDialog();
        if (direct) {
            window.location.href = new URL("/code/", board).href;
        } else {
            showBoard(board, chooseConnection);
        }
    });
}

export {embeddedWifiEnabled, setEmbeddedAiHost, wireEmbeddedFooter, wireEmbeddedWifi};
