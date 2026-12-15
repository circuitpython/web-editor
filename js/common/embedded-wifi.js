import {CONNECT_EMBEDDED_AI, connectEmbeddedAiEditor, serveEmbeddedAiEditor} from "./embedded-ai-editor.js";
import {FileTransferClient} from "./web-file-transfer.js";

const EDITOR_READY = "circuitpython:embedded-editor-ready";
const CHECK_EDITOR = "circuitpython:check-embedded-editor";
const CHANGE_CONNECTION = "circuitpython:change-connection";
const SHOW_EMBEDDED_AI = "circuitpython:show-embedded-ai";
const OPEN_EMBEDDED_AI_SETTINGS = "circuitpython:open-embedded-ai-settings";
const BETA_ORIGIN = "https://code-beta.circuitpython.org";
const DEFAULT_BOARD_HOST = "circuitpython.local";
const BOARD_LOOKUP_TIMEOUT_MS = 10000;
const EDITOR_READY_TIMEOUT_MS = 8000;
let embeddedAiHost = null;

function setEmbeddedAiHost(host) {
    embeddedAiHost = host;
}

function parseBoardAddress(value) {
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
    if (host.endsWith(".local")) return url;
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(host)) return null;

    const [first, second] = host.split(".").map(Number);
    const isPrivate = first === 10 || (first === 172 && second >= 16 && second <= 31)
        || (first === 192 && second === 168) || (first === 169 && second === 254);
    return isPrivate ? url : null;
}

async function resolveBoardAddress(board, signal) {
    const response = await FileTransferClient.getVersionResponse(board.host, {
        credentials: "omit",
        redirect: "follow",
        cache: "no-store",
        targetAddressSpace: "local",
        signal,
    });
    const url = new URL(response.url);
    const resolved = parseBoardAddress(url.origin);
    if (!response.ok || url.pathname !== "/cp/version.json" || url.username || url.password
            || url.search || url.hash || !resolved || resolved.port !== board.port) {
        throw new Error("The board returned an unexpected Web Workflow address.");
    }
    return resolved;
}

function showBoard(board, chooseConnection) {
    const boardPage = new URL("/code/", board);
    const dialog = document.getElementById("embedded-wifi");
    const signIn = dialog.querySelector(".embedded-wifi-sign-in");
    const toolbar = dialog.querySelector(".embedded-wifi-toolbar");
    const login = dialog.querySelector(".embedded-wifi-login");
    const open = dialog.querySelector(".embedded-wifi-open");
    const fallback = dialog.querySelector(".embedded-wifi-fallback");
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
    login.textContent = "The editor opens when the board’s sign-in page finishes loading.";
    open.hidden = false;
    fallback.hidden = false;
    change.textContent = "Change";
    change.setAttribute("aria-label", "Change connection");
    let openingBoardPage = false;
    let editorRequested = false;
    let editorLoaded = false;
    let hasOpenedEditor = false;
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
        open.focus();
    };

    function stopWaitingForEditor() {
        clearTimeout(editorReadyTimer);
        editorReadyTimer = undefined;
    }

    function releaseBoard() {
        stopWaitingForEditor();
        closeAiEditor();
        session.abort();
        frame.remove();
    }

    function confirmLeavingEditor() {
        return !hasOpenedEditor || window.confirm("Save any edits in the board editor before leaving. Close the board editor?");
    }

    function finishOpeningBoardPage() {
        openingBoardPage = false;
        dialog.close();
    }

    function openBoardPage() {
        if (openingBoardPage || !confirmLeavingEditor()) return;
        releaseBoard();
        openingBoardPage = true;
        toolbar.hidden = false;
        toolbar.classList.add("embedded-wifi-opening");
        workspace.hidden = true;
        open.hidden = true;
        fallback.hidden = true;
        login.textContent = `Opening ${boardPage.href}…`;
        change.textContent = "Cancel";
        change.setAttribute("aria-label", "Cancel opening the board page");
        change.focus();
        window.addEventListener("pageshow", finishOpeningBoardPage, {once: true});
        window.location.assign(boardPage.href);
    }

    function editorUnavailable() {
        stopWaitingForEditor();
        if (hasOpenedEditor) {
            login.textContent = "The embedded editor couldn’t reopen.";
        } else {
            openBoardPage();
        }
    }

    function waitForEditor() {
        toolbar.hidden = false;
        toolbar.classList.add("embedded-wifi-opening");
        frame.style.visibility = "hidden";
        login.textContent = "Opening the board editor…";
        editorReadyTimer ??= setTimeout(editorUnavailable, EDITOR_READY_TIMEOUT_MS);
    }

    function openEditor() {
        if (editorRequested || !frame.isConnected) return;
        editorRequested = true;
        open.hidden = true;
        waitForEditor();
        frame.title = "Board editor";
        frame.sandbox.add("allow-scripts");
        const editorUrl = new URL(boardPage);
        editorUrl.hash = new URLSearchParams({"embedded-parent": location.origin}).toString();
        frame.src = editorUrl.href;
        change.focus();
    }
    open.onclick = openEditor;

    function closeBoard(switchWorkflow) {
        if (openingBoardPage) {
            window.stop();
            window.removeEventListener("pageshow", finishOpeningBoardPage);
            finishOpeningBoardPage();
            return;
        }
        if (!confirmLeavingEditor()) return;
        releaseBoard();
        dialog.close();
        if (switchWorkflow) chooseConnection?.();
    }
    change.onclick = () => closeBoard(true);
    fallback.onclick = openBoardPage;
    signIn.querySelector(".embedded-wifi-sign-in-change").onclick = change.onclick;
    dialog.oncancel = event => {
        event.preventDefault();
        closeBoard(false);
    };
    window.addEventListener("message", event => {
        if (!editorRequested || event.origin !== board.origin || event.source !== frame.contentWindow) return;
        if (event.data === EDITOR_READY || event.data?.type === EDITOR_READY) {
            if (!editorLoaded) return;
            if (embeddedAiHost && !event.data?.supportsHostedAi) {
                editorUnavailable();
                return;
            }
            stopWaitingForEditor();
            hasOpenedEditor = true;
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
        if (!editorRequested) {
            openEditor();
            return;
        }
        closeAiEditor();
        waitForEditor();
        editorLoaded = true;
        frame.contentWindow.postMessage(CHECK_EDITOR, board.origin);
    }, {signal: session.signal});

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

function embeddedWifiPreviewRequested() {
    return window.top === window && location.protocol === "https:"
        && new URLSearchParams(location.search).has("embedded-wifi");
}

function embeddedWifiEnabled() {
    return (window.top === window && location.origin === BETA_ORIGIN) || embeddedWifiPreviewRequested();
}

function wireEmbeddedWifi(modal, closeConnectDialog, chooseConnection) {
    if (!embeddedWifiEnabled()) return;

    const options = modal.querySelector(".embedded-wifi-options");
    const setup = options.querySelector(".embedded-wifi-setup");
    setup.append(...modal.querySelectorAll("#web-instructions > .step"));
    options.hidden = false;
    const form = modal.querySelector(".embedded-wifi-form");
    const input = form.elements.namedItem("board-address");
    const status = form.querySelector(".embedded-wifi-error");
    const connect = form.querySelector('button[type="submit"]');
    let lookup;

    function cancelLookup() {
        lookup?.abort();
    }

    input.addEventListener("input", () => {
        cancelLookup();
        status.textContent = "";
    });
    form.addEventListener("submit", async event => {
        event.preventDefault();
        const direct = event.submitter?.value === "board-page";
        const board = parseBoardAddress(input.value.trim() || DEFAULT_BOARD_HOST);
        if (!board) {
            status.textContent = "Enter the board's private IP address or .local name.";
            input.focus();
            return;
        }
        if (direct) {
            closeConnectDialog();
            window.location.href = new URL("/code/", board).href;
            return;
        }
        if (lookup) return;

        let address = board;
        if (board.hostname === DEFAULT_BOARD_HOST) {
            lookup = new AbortController();
            const {signal} = lookup;
            const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(BOARD_LOOKUP_TIMEOUT_MS)]);
            connect.disabled = true;
            status.textContent = "Looking for circuitpython.local…";
            try {
                address = await resolveBoardAddress(board, requestSignal);
            } catch {
                if (!signal.aborted && modal.isConnected) {
                    status.textContent = "Couldn’t find circuitpython.local. Try the board’s IP address or unique .local name.";
                }
                return;
            } finally {
                lookup = undefined;
                connect.disabled = false;
            }
            if (signal.aborted || !modal.isConnected) return;
        }
        closeConnectDialog();
        showBoard(address, chooseConnection);
    });
    return cancelLookup;
}

export {embeddedWifiEnabled, embeddedWifiPreviewRequested, setEmbeddedAiHost, wireEmbeddedFooter, wireEmbeddedWifi};
