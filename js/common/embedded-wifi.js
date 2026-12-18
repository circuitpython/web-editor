import {CONNECT_EMBEDDED_AI, connectEmbeddedAiEditor, serveEmbeddedAiEditor} from "./embedded-ai-editor.js";
import {FileTransferClient} from "./web-file-transfer.js";
import {mountAiPanel} from "../layout.js";

const EDITOR_READY = "circuitpython:embedded-editor-ready";
const CHECK_EDITOR = "circuitpython:check-embedded-editor";
const CHANGE_CONNECTION = "circuitpython:change-connection";
const OPEN_EMBEDDED_AI_SETTINGS = "circuitpython:open-embedded-ai-settings";
const BETA_ORIGIN = "https://code-beta.circuitpython.org";
const DEFAULT_BOARD_HOST = "circuitpython.local";
const LAST_ALIAS_BOARD_KEY = "web-workflow-last-alias-board";
const BOARD_LOOKUP_TIMEOUT_MS = 20000;
const BOARD_RECOVERY_TIMEOUT_MS = 5000;
const EDITOR_READY_TIMEOUT_MS = 8000;
let canRecoverAliasBoard = performance.getEntriesByType("navigation")[0]?.type === "reload";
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

    return url.hostname.endsWith(".local") || isPrivateBoardIp(url.hostname) ? url : null;
}

function isPrivateBoardIp(host) {
    if (typeof host !== "string" || !/^\d+\.\d+\.\d+\.\d+$/.test(host)) return false;
    const [first, second] = host.split(".").map(Number);
    return first === 10 || (first === 172 && second >= 16 && second <= 31)
        || (first === 192 && second === 168) || (first === 169 && second === 254);
}

function boardUid(version) {
    const uid = version?.UID ?? version?.uid;
    return typeof uid === "string" && uid.length ? uid.toLowerCase() : null;
}

function aliasBoardRecord(alias, version) {
    const uid = boardUid(version);
    if (!uid || !isPrivateBoardIp(version.ip)) return null;
    const address = parseBoardAddress(`http://${version.ip}${alias.port ? ":" + alias.port : ""}`);
    return address ? {alias: alias.origin, origin: address.origin, uid} : null;
}

function rememberAliasBoard(record) {
    canRecoverAliasBoard = false;
    try {
        if (record) sessionStorage.setItem(LAST_ALIAS_BOARD_KEY, JSON.stringify(record));
        else sessionStorage.removeItem(LAST_ALIAS_BOARD_KEY);
    } catch {
        // Storage may be unavailable in some browsing modes.
    }
}

function previousAliasBoard(alias) {
    if (!canRecoverAliasBoard) return null;
    try {
        const record = JSON.parse(sessionStorage.getItem(LAST_ALIAS_BOARD_KEY));
        if (record?.alias === alias.origin && typeof record.uid === "string") {
            const address = parseBoardAddress(record.origin);
            if (address?.protocol === "http:" && address.port === alias.port && isPrivateBoardIp(address.hostname)) {
                return {address, record};
            }
        }
    } catch {
        // An unavailable or invalid record leaves normal discovery in charge.
    }
    return null;
}

async function resolveBoardAddress(board, signal) {
    const response = await FileTransferClient.getVersionResponse(board.host, {
        credentials: "omit",
        redirect: board.hostname === DEFAULT_BOARD_HOST ? "follow" : "error",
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
    return {address: resolved, version: await response.json()};
}

async function recoverAliasBoard(previous, signal) {
    try {
        const lookup = AbortSignal.any([signal, AbortSignal.timeout(BOARD_RECOVERY_TIMEOUT_MS)]);
        const {address, version} = await resolveBoardAddress(previous.address, lookup);
        if (boardUid(version) === previous.record.uid) return {address, aliasBoard: previous.record};
    } catch {
        signal.throwIfAborted();
    }
    return null;
}

async function resolveBoardAlias(alias, signal, showStatus) {
    try {
        // The redirect from circuitpython.local can require two separate mDNS lookups.
        const lookupSignal = AbortSignal.any([signal, AbortSignal.timeout(BOARD_LOOKUP_TIMEOUT_MS)]);
        const {address, version} = await resolveBoardAddress(alias, lookupSignal);
        return {address, aliasBoard: aliasBoardRecord(alias, version)};
    } catch {
        signal.throwIfAborted();
    }

    const previous = previousAliasBoard(alias);
    if (!previous) {
        throw new Error("Couldn’t find circuitpython.local. Try the board’s unique .local name or IP address.");
    }
    showStatus("Reconnecting to the previous board…");
    const recovered = await recoverAliasBoard(previous, signal);
    if (recovered) return recovered;
    throw new Error("Couldn’t find circuitpython.local or verify the previous board at its saved address. Check the board’s Web Workflow connection, then try again.");
}

function showBoard(board, chooseConnection, aliasBoard) {
    const boardPage = new URL("/code/", board);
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
    login.textContent = "The editor opens when the board’s sign-in page finishes loading.";
    open.hidden = false;
    let editorRequested = false;
    let editorLoaded = false;
    let hasOpenedEditor = false;
    let waitingForEditor = false;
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

    function cancelBoardSession() {
        stopWaitingForEditor();
        closeAiEditor();
        session.abort();
    }

    function releaseBoard() {
        cancelBoardSession();
        frame.remove();
    }

    function confirmLeavingEditor() {
        return !hasOpenedEditor || window.confirm("Save any edits in the board editor before leaving. Close the board editor?");
    }

    function openBoardPage() {
        if (closeBoard(false)) window.location.assign(boardPage.href);
    }

    function showStartupStatus(message) {
        stopWaitingForEditor();
        if (dialog.open && !session.signal.aborted) login.textContent = message;
    }

    function waitForEditor() {
        if (waitingForEditor) return;
        waitingForEditor = true;
        toolbar.hidden = false;
        toolbar.classList.add("embedded-wifi-opening");
        frame.style.visibility = "hidden";
        login.textContent = "Opening the board editor…";
        editorReadyTimer = setTimeout(() => {
            showStartupStatus("Still waiting for the board editor. Choose Change to try again, or open the board’s own page.");
        }, EDITOR_READY_TIMEOUT_MS);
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
        if (!confirmLeavingEditor()) return false;
        releaseBoard();
        dialog.close();
        if (switchWorkflow) chooseConnection?.();
        return true;
    }
    change.onclick = () => closeBoard(true);
    dialog.querySelector(".embedded-wifi-fallback").onclick = openBoardPage;
    signIn.querySelector(".embedded-wifi-sign-in-change").onclick = change.onclick;
    dialog.oncancel = event => {
        event.preventDefault();
        closeBoard(false);
    };
    dialog.addEventListener("close", releaseBoard, {once: true, signal: session.signal});
    window.addEventListener("pagehide", event => {
        // Leave the frame in place while the browser delivers its own pagehide.
        cancelBoardSession();
        if (event.persisted) {
            window.addEventListener("pageshow", () => {
                frame.remove();
                dialog.close();
            }, {once: true});
        }
    }, {once: true, signal: session.signal});
    window.addEventListener("message", event => {
        if (!editorRequested || event.origin !== board.origin || event.source !== frame.contentWindow) return;
        if (event.data === EDITOR_READY || event.data?.type === EDITOR_READY) {
            if (!editorLoaded) return;
            if (embeddedAiHost && !event.data?.supportsHostedAi) {
                showStartupStatus("This board editor needs a newer Code Editor build for hosted AI. You can change the connection or open the board’s own page.");
                return;
            }
            stopWaitingForEditor();
            waitingForEditor = false;
            if (!hasOpenedEditor) rememberAliasBoard(aliasBoard);
            hasOpenedEditor = true;
            toolbar.hidden = true;
            frame.style.visibility = "";
            if (embeddedAiHost && !aiEditor) {
                const channel = new MessageChannel();
                const editor = connectEmbeddedAiEditor(channel.port1, {
                    onPanelBounds(bounds) {
                        if (aiEditor === editor) embeddedAiHost.setPanelBounds(bounds);
                    },
                    onTracebackExplain(traceback) {
                        if (aiEditor === editor) embeddedAiHost.openTracebackExplanation(traceback);
                    },
                });
                aiEditor = editor;
                embeddedAiHost.setEditor(aiEditor, frame);
                frame.contentWindow.postMessage(CONNECT_EMBEDDED_AI, board.origin, [channel.port2]);
            }
        } else if (event.data === CHANGE_CONNECTION) {
            closeBoard(true);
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

// The editor owns the splitter and publishes the reserved area for the hosted panel.
function observeAiPanelBounds(slot, port) {
    const blackout = document.getElementById("blackout");

    function publishBounds() {
        const {left, top, width, height} = slot.getBoundingClientRect();
        const visible = !slot.hidden && !blackout?.classList.contains("is-blacked-out") && width > 0 && height > 0;
        port.postMessage({type: "panel-bounds", bounds: visible ? {left, top, width, height} : null});
    }

    const resizeObserver = new ResizeObserver(publishBounds);
    resizeObserver.observe(slot);
    const blackoutObserver = new MutationObserver(publishBounds);
    if (blackout) blackoutObserver.observe(blackout, {attributes: true, attributeFilter: ["class"]});
    publishBounds();
    return () => {
        resizeObserver.disconnect();
        blackoutObserver.disconnect();
    };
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
    let aiSlot;
    const announceReady = () => window.parent.postMessage({type: EDITOR_READY, supportsHostedAi: Boolean(aiCommands)}, parent.origin);
    window.addEventListener("message", event => {
        if (event.source !== window.parent || event.origin !== parent.origin) return;
        if (event.data === CHECK_EDITOR) {
            announceReady();
        } else if (aiCommands && event.data === CONNECT_EMBEDDED_AI && event.ports.length === 1) {
            stopAiEditor?.();
            if (!aiSlot) {
                aiSlot = document.createElement("div");
                aiSlot.className = "embedded-wifi-ai-slot";
                mountAiPanel(aiSlot);
                footer.querySelector("#btn-mode-ai").classList.add("embedded-wifi-ai-button");
                aiCommands.mountControls(() => window.parent.postMessage(OPEN_EMBEDDED_AI_SETTINGS, parent.origin));
            }
            const [port] = event.ports;
            const stopObserving = observeAiPanelBounds(aiSlot, port);
            const stopSerialTracebacks = aiCommands.mountSerialTracebacks(traceback => {
                port.postMessage({type: "traceback-explain", traceback});
            });
            stopAiEditor = serveEmbeddedAiEditor(port, aiCommands, {
                onPanelHeight(height) {
                    aiSlot.style.setProperty("--embedded-ai-panel-height", height + "px");
                },
                onClose() {
                    stopObserving();
                    stopSerialTracebacks();
                    aiSlot.style.removeProperty("--embedded-ai-panel-height");
                    aiCommands.clearHistory();
                },
            });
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
        let aliasBoard;
        if (board.hostname === DEFAULT_BOARD_HOST) {
            lookup = new AbortController();
            const {signal} = lookup;
            connect.disabled = true;
            status.textContent = "Looking for circuitpython.local…";
            try {
                const resolved = await resolveBoardAlias(board, signal, message => { status.textContent = message; });
                address = resolved.address;
                aliasBoard = resolved.aliasBoard;
            } catch (error) {
                if (!signal.aborted && modal.isConnected) status.textContent = error.message;
                return;
            } finally {
                lookup = undefined;
                connect.disabled = false;
            }
            if (signal.aborted || !modal.isConnected) return;
        }
        closeConnectDialog();
        showBoard(address, chooseConnection, aliasBoard);
    });
    window.addEventListener("pagehide", cancelLookup, {once: true});
    return () => {
        window.removeEventListener("pagehide", cancelLookup);
        cancelLookup();
    };
}

export {embeddedWifiEnabled, embeddedWifiPreviewRequested, setEmbeddedAiHost, wireEmbeddedFooter, wireEmbeddedWifi};
