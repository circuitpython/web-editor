import { basicSetup } from "codemirror";
import { EditorView, keymap } from "@codemirror/view";
import { EditorState, Compartment } from "@codemirror/state";
import { indentWithTab, isolateHistory, redo, undo } from "@codemirror/commands";
import { python } from "@codemirror/lang-python";
import { json } from "@codemirror/lang-json";
import { html } from "@codemirror/lang-html";
import { css } from "@codemirror/lang-css";
import { javascript } from "@codemirror/lang-javascript";
import { xml } from "@codemirror/lang-xml";
import { markdown } from "@codemirror/lang-markdown";
import { syntaxHighlighting, indentUnit } from "@codemirror/language";
import { classHighlighter } from "@lezer/highlight";
import initRuffFormatter, { PositionEncoding, Workspace } from "@astral-sh/ruff-wasm-web";
import { circuitpythonHighlight } from "./common/circuitpython_highlight.js";
import { getFileIcon } from "./common/file_dialog.js";
import { BLEFileTransferTimeoutError } from "./common/ble-file-transfer.js";
import { embeddedWifiEnabled, embeddedWifiPreviewRequested, wireEmbeddedFooter } from "./common/embedded-wifi.js";
import { mountEmbeddedWifiAi } from "./common/embedded-wifi-ai.js";

import { Terminal } from '@xterm/xterm';
import { WebLinksAddon } from '@xterm/addon-web-links';

import state from './state.js'
import { BLEWorkflow } from './workflows/ble.js';
import { USBWorkflow } from './workflows/usb.js';
import { WebWorkflow } from './workflows/web.js';
import { isValidBackend, getBackendWorkflow, getWorkflowBackendName } from './workflows/workflow.js';
import { ButtonValueDialog, MessageModal, UnsavedDialog } from './common/dialogs.js';
import { isLocal, isMdns, isIp, switchUrl, getUrlParam } from './common/utilities.js';
import { Settings } from './common/settings.js';
import { CONNTYPE } from './constants.js';
import './layout.js'; // load for side effects only
import { setupPlotterChart } from "./common/plotter.js";
import { mainContent, showEditor, showSerial, refitTerminal } from './layout.js';
import { registerPWA } from "./common/pwa.js";
import { createAiIntegrationPanel } from "./common/ai-integration.js";
import { createAiEditHistory } from "./common/ai-edit-history.js";
import { mountInlineTracebackActions } from "./common/serial-traceback-actions.js";
import { createAiIntegrationSettingsDialog } from "./common/ai-integration-settings.js";
import { createAiIntegrationClient } from "./common/ai-integration-client.js";

registerPWA();

// Instantiate workflows
let workflows = {};
workflows[CONNTYPE.Ble] = new BLEWorkflow();
workflows[CONNTYPE.Usb] = new USBWorkflow();
workflows[CONNTYPE.Web] = new WebWorkflow();

let workflow = null;
let workflowSelection = 0;
// The editor's dirty state and URL handoff use the saved prefix.
// Partial writes use only bytes confirmed on the current file-transfer connection.
let unchanged = 0;
let lastWrite = null;
let connectionPromise = null;
let debugMessageAnsi = null;
let formatterInitPromise = null;
let formatterWorkspace = null;
let currentEditorPath = null;
let nextEditorTabId = 1;
let editorTabs = [];
let activeEditorTabId = null;
let aiIntegrationPanel = null;
let openEmbeddedAiSettings = null;
const aiEditHistory = createAiEditHistory();

const btnRestart = document.querySelector('.btn-restart');
const btnHalt = document.querySelector('.btn-halt');
const btnPlotter = document.querySelector('.btn-plotter');
const btnClear = document.querySelector('.btn-clear');
let btnConnect = document.querySelectorAll('.btn-connect');
const btnNew = document.querySelectorAll('.btn-new');
const btnOpen = document.querySelectorAll('.btn-open');
const btnFormat = document.querySelectorAll('.btn-format');
const btnSave = document.querySelectorAll('.btn-save');
const btnSaveAs = document.querySelectorAll('.btn-save-as');
const btnSaveRun = document.querySelectorAll('.btn-save-run');
const btnInfo = document.querySelector('.btn-info');
const btnSettings = document.querySelector('.btn-settings');
const terminalTitle = document.getElementById('terminal-title');
const serialPlotter = document.getElementById('plotter');
const connectionIndicator = document.getElementById('connection-indicator');
const connectionName = document.getElementById('connection-name');
const editorTabsElement = document.getElementById('editor-tabs');
const editorTabSelect = document.getElementById('editor-tab-select');

const messageDialog = new MessageModal("message");
const connectionType = new ButtonValueDialog("connection-type");
const closeTabDialog = new UnsavedDialog("unsaved");
const localAi = import.meta.env.DEV && ["ai", "ai-browser"].includes(import.meta.env.MODE)
    && ["localhost", "127.0.0.1"].includes(window.location.hostname);
const hostedBetaAi = import.meta.env.HOSTED_BETA_AI && window.location.origin === "https://code-beta.circuitpython.org"
    && document.getElementById("hosted-beta-ai-policy") !== null;
const browserKeys = hostedBetaAi || (localAi && import.meta.env.MODE === "ai-browser");
const aiClient = (localAi || hostedBetaAi) ? createAiIntegrationClient(browserKeys) : null;
const aiKeyDialog = aiClient ? createAiIntegrationSettingsDialog(aiClient, hostedBetaAi) : null;
const settings = new Settings(() => aiKeyDialog ? openAiKeySettings : openEmbeddedAiSettings);

if (aiClient?.protection) {
    window.addEventListener("pagehide", () => {
        aiKeyDialog.close();
        try {
            aiClient.protection.lock();
        } catch {
            // The lock clears the in-memory key even if browser storage is unavailable.
        }
    });
    window.addEventListener("pageshow", event => {
        if (event.persisted) void aiIntegrationPanel?.refreshSettings();
    });
}

async function openAiKeySettings() {
    await aiKeyDialog.open();
    void aiIntegrationPanel?.refreshSettings();
}

const DEFAULT_EDITOR_FONT_SIZE = 16;
const MIN_EDITOR_FONT_SIZE = 8;
const MAX_EDITOR_FONT_SIZE = 48;

// localStorage key used to remember the most recently chosen backend
// ("web" | "ble" | "usb"). When the user clicks Connect after a
// disconnect, we prefer the last backend over re-prompting for one.
const LAST_BACKEND_KEY = "webeditor.lastBackend";

const CONNECTION_DETAILS = {
    [CONNTYPE.Web]: {
        label: "WiFi",
        iconClass: "fa-solid fa-wifi",
    },
    [CONNTYPE.Ble]: {
        label: "Bluetooth",
        iconClass: "fa-brands fa-bluetooth-b",
    },
    [CONNTYPE.Usb]: {
        label: "USB",
        iconClass: "fa-brands fa-usb",
    },
};

function getLastBackend() {
    try {
        const name = window.localStorage.getItem(LAST_BACKEND_KEY);
        if (name && isValidBackend(name)) {
            return getBackendWorkflow(name);
        }
    } catch (e) {
        // localStorage may be unavailable (privacy mode, etc.) — that's fine
    }
    return null;
}

function rememberLastBackend(workflowType) {
    try {
        const name = getWorkflowBackendName(workflowType);
        if (name) {
            window.localStorage.setItem(LAST_BACKEND_KEY, name);
        }
    } catch (e) {
        // ignore — non-fatal
    }
}

function getConnectionIndicatorType() {
    if (workflow && workflow.type !== CONNTYPE.None) {
        return workflow.type;
    }
    return getLastBackend();
}

function getConnectButtonState(isConnected) {
    return {
        label: isConnected ? "Disconnect" : "Connect",
        title: isConnected ? "Disconnect" : "Connect",
    };
}

function getConnectionIndicatorState(isConnected) {
    const connectionType = getConnectionIndicatorType();
    const details = CONNECTION_DETAILS[connectionType];

    if (!details) {
        return null;
    }

    const title = isConnected
        ? `Connected with ${details.label}`
        : `Last connection: ${details.label}`;

    return {
        iconClass: details.iconClass,
        title,
    };
}

function getConnectButtons() {
    btnConnect = document.querySelectorAll('.btn-connect');
    return btnConnect;
}

const editorTheme = EditorView.theme({}, {dark: getCssVar('editor-theme-dark').trim() === '1'});
const editorFontSizeCompartment = new Compartment();

function getEditorFontSize() {
    const fontSize = Number.parseInt(settings.getSetting('editorFontSize'), 10);
    if (Number.isNaN(fontSize)) {
        return DEFAULT_EDITOR_FONT_SIZE;
    }
    return Math.min(Math.max(fontSize, MIN_EDITOR_FONT_SIZE), MAX_EDITOR_FONT_SIZE);
}

function editorFontSizeTheme() {
    return EditorView.theme({
        "&": {
            fontSize: `${getEditorFontSize()}px`,
        },
    });
}

// Map file extensions to a CodeMirror 6 language extension factory.
// Anything not in this map falls back to plain text (no language plugin).
// Python is handled separately because it also gets the CircuitPython
// highlight overlay.
const LANGUAGE_EXTENSION_MAP = {
    "css":  css,
    "htm":  html,
    "html": html,
    "js":   javascript,
    "json": json,
    "md":   markdown,
    "xml":  xml,
};

function getFileExtensionFromPath(path) {
    if (!path) return null;
    // Use the basename so a dotted directory in the path doesn't fool us.
    const base = path.split("/").pop();
    if (!base || base.indexOf(".") < 0) return null;
    return base.split(".").pop().toLowerCase();
}

function isPythonFilePath(path) {
    if (path === null || path === undefined) {
        return true;
    }
    return getFileExtensionFromPath(path) === "py";
}

function updateFormatterButtonState(path) {
    const enabled = isPythonFilePath(path);
    btnFormat.forEach((element) => {
        element.disabled = !enabled;
        element.setAttribute("aria-disabled", enabled ? "false" : "true");
    });
}

// Pick the CodeMirror language extensions to use for a given file path.
// Returns an array so callers can spread it directly into the editor's
// extension list. New (untitled) docs default to Python so the editor
// behaves the same as before for the common "create code.py" case.
function languageExtensionsForPath(path) {
    if (path === null || path === undefined) {
        return [python(), circuitpythonHighlight];
    }
    const ext = getFileExtensionFromPath(path);
    if (ext === "py") {
        return [python(), circuitpythonHighlight];
    }
    if (ext && Object.prototype.hasOwnProperty.call(LANGUAGE_EXTENSION_MAP, ext)) {
        return [LANGUAGE_EXTENSION_MAP[ext]()];
    }
    return [];
}

// Compartment used so we can hot-swap the language plugin when the
// active file's extension changes (e.g. user opens an .html file, or
// uses Save As to rename code.py to test.html).
const languageCompartment = new Compartment();

// Track which path the editor's language plugin is currently configured
// for, so we can decide whether a reconfigure is actually needed.
let editorLanguagePath = null;

function extensionKey(path) {
    if (path === null || path === undefined) return "__null__";
    const ext = getFileExtensionFromPath(path);
    return ext || "__noext__";
}

// Apply the language plugin matching `path` to the running editor.
// Safe to call before `editor` exists (the initial state already gets
// the correct language via languageCompartment.of(...) below).
function setEditorLanguageForPath(path) {
    if (!editor) {
        editorLanguagePath = path;
        return;
    }
    if (extensionKey(path) === extensionKey(editorLanguagePath)) {
        // Same language plugin would be installed — skip the
        // reconfigure to avoid needlessly resetting language-internal
        // state (folds, parser caches, etc.).
        return;
    }
    editorLanguagePath = path;
    editor.dispatch({
        effects: languageCompartment.reconfigure(
            languageExtensionsForPath(path),
        ),
    });
}

function getActiveTab() {
    return editorTabs.find((tab) => tab.id === activeEditorTabId) || null;
}

function getTabDocumentLength(tab) {
    if (!tab) {
        return 0;
    }
    if (tab.id === activeEditorTabId && editor) {
        return editor.state.doc.length;
    }
    return tab.editorState.doc.length;
}

function isTabDirty(tab) {
    return !!tab && tab.unchanged !== getTabDocumentLength(tab);
}

function hasDirtyTabs() {
    return editorTabs.some((tab) => isTabDirty(tab));
}

function captureActiveEditorState() {
    const activeTab = getActiveTab();
    if (activeTab && editor) {
        activeTab.editorState = editor.state;
        activeTab.unchanged = unchanged;
        activeTab.scrollPosition = getEditorScrollPosition();
    }
}

function getEditorScroller() {
    return editor?.scrollDOM || document.querySelector("#editor .cm-scroller");
}

function getEditorScrollPosition() {
    const scroller = getEditorScroller();
    return {
        left: scroller ? scroller.scrollLeft : 0,
        top: scroller ? scroller.scrollTop : 0,
    };
}

function restoreEditorScrollPosition(tab) {
    const scrollPosition = tab?.scrollPosition;
    if (!scrollPosition) {
        return;
    }

    window.requestAnimationFrame(() => {
        const scroller = getEditorScroller();
        if (!scroller) {
            return;
        }
        scroller.scrollLeft = scrollPosition.left;
        scroller.scrollTop = scrollPosition.top;
    });
}

function getTabLabel(tab) {
    if (!tab.path) {
        return tab.id === "1" ? "New Document" : `New Document ${tab.id}`;
    }
    return tab.path.split("/").pop() || tab.path;
}

function renderEditorTabs() {
    if (!editorTabsElement) {
        return;
    }

    const tabButtons = editorTabs.map((tab) => {
        const tabButton = document.createElement("div");
        tabButton.className = "editor-tab";
        tabButton.setAttribute("role", "tab");
        tabButton.setAttribute("aria-selected", tab.id === activeEditorTabId ? "true" : "false");
        tabButton.tabIndex = tab.id === activeEditorTabId ? 0 : -1;
        tabButton.title = tab.path || getTabLabel(tab);
        tabButton.dataset.tabId = tab.id;
        tabButton.classList.toggle("active", tab.id === activeEditorTabId);
        tabButton.classList.toggle("unsaved", isTabDirty(tab));

        const [style, icon] = getFileIcon(tab.path);
        const iconElement = document.createElement("i");
        iconElement.className = `${style} ${icon}`;
        iconElement.setAttribute("aria-hidden", "true");

        const labelElement = document.createElement("span");
        labelElement.className = "editor-tab-label";
        labelElement.textContent = getTabLabel(tab);

        const dirtyElement = document.createElement("span");
        dirtyElement.className = "editor-tab-dirty";
        dirtyElement.textContent = "*";
        dirtyElement.title = "Unsaved changes";
        dirtyElement.setAttribute("aria-label", "Unsaved changes");

        const closeButton = document.createElement("button");
        closeButton.type = "button";
        closeButton.className = "editor-tab-close";
        closeButton.title = `Close ${getTabLabel(tab)}`;
        closeButton.setAttribute("aria-label", `Close ${getTabLabel(tab)}`);
        closeButton.innerHTML = '<i class="fa-solid fa-xmark" aria-hidden="true"></i>';
        closeButton.addEventListener("click", async (event) => {
            event.preventDefault();
            event.stopPropagation();
            await closeEditorTab(tab.id);
        });

        tabButton.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            activateEditorTab(tab.id);
        });
        tabButton.addEventListener("keydown", (event) => {
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                activateEditorTab(tab.id);
            }
        });

        tabButton.append(iconElement, labelElement, dirtyElement, closeButton);
        return tabButton;
    });

    editorTabsElement.replaceChildren(...tabButtons);
    renderEditorTabSelect();
    mainContent.classList.toggle("unsaved", !!getActiveTab() && isDirty());
}

function renderEditorTabSelect() {
    if (!editorTabSelect) {
        return;
    }

    const options = editorTabs.map((tab) => {
        const option = document.createElement("option");
        option.value = tab.id;
        option.textContent = `${isTabDirty(tab) ? "* " : ""}${tab.path || getTabLabel(tab)}`;
        return option;
    });

    editorTabSelect.replaceChildren(...options);
    editorTabSelect.value = activeEditorTabId || "";
    editorTabSelect.hidden = editorTabs.length < 2;
}

function createEditorTab(path = null, contents = "", saved = true, activate = true) {
    const savedPosition = saved === true ? contents.length : saved === false ? 0 : saved;
    const tab = {
        id: String(nextEditorTabId++),
        path,
        unchanged: savedPosition,
        scrollPosition: { left: 0, top: 0 },
        editorState: EditorState.create({
            doc: contents,
            extensions: buildEditorExtensions(path),
        }),
    };
    editorTabs.push(tab);
    if (activate) {
        activateEditorTab(tab.id);
    } else {
        renderEditorTabs();
    }
    return tab;
}

function findTabByPath(path) {
    if (path === null) {
        return null;
    }
    return editorTabs.find((tab) => tab.path === path) || null;
}

function activateEditorTab(tabId) {
    const nextTab = editorTabs.find((tab) => tab.id === tabId);
    if (!nextTab) {
        return false;
    }

    if (activeEditorTabId === tabId) {
        renderEditorTabs();
        return true;
    }

    captureActiveEditorState();
    activeEditorTabId = tabId;
    editor.setState(nextTab.editorState);
    editorLanguagePath = nextTab.path;
    unchanged = nextTab.unchanged;
    setFilename(nextTab.path);
    renderEditorTabs();
    editor.focus();
    restoreEditorScrollPosition(nextTab);
    return true;
}

async function closeEditorTab(tabId) {
    const tab = editorTabs.find((entry) => entry.id === tabId);
    if (!tab) {
        return false;
    }

    if (isTabDirty(tab)) {
        if (tab.id !== activeEditorTabId) {
            activateEditorTab(tab.id);
        }
        const result = await closeTabDialog.open("Current changes will be lost. Do you want to save?");
        if (result === null) {
            return false;
        }
        if (result && !await saveFile()) {
            return false;
        }
    }

    const closingIndex = editorTabs.findIndex((entry) => entry.id === tabId);
    editorTabs.splice(closingIndex, 1);

    if (editorTabs.length < 1) {
        createEditorTab(null, "", true, true);
        return true;
    }

    if (activeEditorTabId === tabId) {
        const nextIndex = Math.min(closingIndex, editorTabs.length - 1);
        activeEditorTabId = null;
        activateEditorTab(editorTabs[nextIndex].id);
    } else {
        renderEditorTabs();
    }
    return true;
}

document.addEventListener('DOMContentLoaded', function() {
    document.getElementById('mobile-menu-button').addEventListener('click', handleMobileToggle);
    document.querySelectorAll('#mobile-menu-contents li a').forEach((element) => {
        element.addEventListener('click', handleMobileToggle);
    });
});

if (editorTabSelect) {
    editorTabSelect.addEventListener('change', (event) => {
        activateEditorTab(event.target.value);
    });
}

function handleMobileToggle(event) {
    event.preventDefault();

    const menuButton = document.getElementById('mobile-menu-button');
    const menuContainer = document.getElementById('mobile-menu-contents');
    const expanded = !menuContainer.classList.toggle('hidden');
    menuButton.setAttribute('aria-expanded', String(expanded));

    const menuIcon = menuButton.querySelector('i');
    menuIcon.classList.toggle('fa-bars', !expanded);
    menuIcon.classList.toggle('fa-times', expanded);
}

// New Link/Button (Mobile and Desktop Layout)
btnNew.forEach((element) => {
    element.addEventListener('click', async function(e) {
        e.preventDefault();
        e.stopPropagation();
        await newFile();
    });
});

// Open Link/Button (Mobile and Desktop Layout)
btnOpen.forEach((element) => {
    element.addEventListener('click', async function(e) {
        e.preventDefault();
        e.stopPropagation();
        await openFile();
    });
});

// Format Link/Button (Mobile and Desktop Layout)
btnFormat.forEach((element) => {
    element.addEventListener('click', async function(e) {
        e.preventDefault();
        e.stopPropagation();
        if (await formatCurrentFile()) showEditor();
    });
});

// Save Link/Button (Mobile and Desktop Layout)
btnSave.forEach((element) => {
    element.addEventListener('click', async function(e) {
        e.preventDefault();
        e.stopPropagation();
        await saveFile();
    });
});

// Save As Link/Button (Mobile and Desktop Layout)
btnSaveAs.forEach((element) => {
    element.addEventListener('click', async function(e) {
        e.preventDefault();
        e.stopPropagation();
        if (await checkConnected()) {
            let path = await workflow.saveFileAs();
            if (path !== null) {
                console.log("Current File Changed to: " + workflow.currentFilename);
            }
        }
    });
});

// Save + Run Link/Button (Mobile and Desktop Layout)
btnSaveRun.forEach((element) => {
    element.addEventListener('click', async function(e) {
        e.preventDefault();
        e.stopPropagation();
        await saveRunFile();
    });
});

// Restart Button
btnRestart.addEventListener('click', async function(e) {
    if (await checkConnected()) {
        // Perform a device soft restart
        await workflow.restartDevice();
    }
});

// Halt Button
btnHalt.addEventListener('click', async function(e) {
    if (await checkConnected()) {
        // Perform a device soft halt
        await workflow.haltScript();
    }
});

// Clear Button
btnClear.addEventListener('click', async function(e) {
    if (workflow.plotterChart){
        workflow.plotterChart.data.datasets.forEach((dataSet, index) => {
            workflow.plotterChart.data.datasets[index].data = [];
        });
        workflow.plotterChart.data.labels = [];
        workflow.plotterChart.options.scales.y.min = -1;
        workflow.plotterChart.options.scales.y.max = 1;
        workflow.plotterChart.update();
    }
    state.terminal.clear();
});

// Plotter Button
btnPlotter.addEventListener('click', async function(e){
    serialPlotter.classList.toggle("hidden");
    if (workflow && !workflow.plotterEnabled){
        await setupPlotterChart(workflow);
        workflow.plotterEnabled = true;
    }
});

btnInfo.addEventListener('click', async function(e) {
    if (await checkConnected()) {
        await workflow.showInfo(getDocState());
    }
});

async function showEditorSettings() {
    if (await settings.showDialog()) {
        applySettings();
    }
}

btnSettings.addEventListener('click', showEditorSettings);

// Basic functions used for buttons and hotkeys
async function openFile() {
    if (await checkConnected()) {
        await workflow.openFileDialog(async (path) => {
            if (path === null) {
                return;
            }
            const existingTab = findTabByPath(path);
            if (existingTab) {
                showEditor();
                activateEditorTab(existingTab.id);
                return;
            }
            const contents = await workflow.readFile(path);
            showEditor();
            loadFileContents(path, contents);
        });
    }
}

async function initFormatter() {
    if (!formatterInitPromise) {
        formatterInitPromise = initRuffFormatter().then(() => {
            formatterWorkspace = new Workspace(
                {
                    "line-length": 88,
                    "indent-width": 4,
                    format: {
                        "indent-style": "space",
                        "quote-style": "double",
                    },
                },
                PositionEncoding.Utf16,
            );
        });
    }
    return formatterInitPromise;
}

async function formatPythonSource(source) {
    await initFormatter();
    return formatterWorkspace.format(source);
}

async function formatCurrentFile() {
    const path = currentEditorPath;
    if (!isPythonFilePath(path)) {
        await showMessage("Format is only available for Python files.");
        return false;
    }

    const tab = getActiveTab();
    const doc = editor.state.doc;
    try {
        const contents = doc.toString();
        const formatted = await formatPythonSource(contents);
        if (getActiveTab() !== tab || editor.state.doc !== doc || currentEditorPath !== path) return false;

        if (formatted !== contents) {
            editor.dispatch({
                changes: {
                    from: 0,
                    to: doc.length,
                    insert: formatted,
                },
            });
        }
        return true;
    } catch (e) {
        console.error("Could not format Python file", e);
        await showMessage(`Could not format Python file. ${e.message || e}`);
        return false;
    }
}

async function saveFile() {
    if (await checkConnected()) {
        await workflow.saveFile();
    }
}

async function newFile() {
    if (await checkConnected()) {
        showEditor();
        createEditorTab(null, "", true, true);
    }
}

async function saveRunFile() {
    if (await checkConnected()) {
        const savingWorkflow = workflow;
        const selection = workflowSelection;
        const fileHelper = savingWorkflow.fileHelper;
        const tab = getActiveTab();
        // workflow.saveFile() now propagates the real save result -- only
        // soft-restart / re-import once the PUT actually succeeded. Otherwise
        // we would reboot the board running the old code.py while the editor
        // still had the unsaved edits (issue #460).
        if (await savingWorkflow.saveFile() && workflowSelection === selection
                && savingWorkflow.fileHelper === fileHelper && getActiveTab() === tab
                && savingWorkflow.connectionStatus()) {
            await savingWorkflow.runCurrentCode();
        }
    }
}

function setSaved(saved) {
    const activeTab = getActiveTab();
    if (saved) {
        if (activeTab && editor) {
            activeTab.unchanged = editor.state.doc.length;
            activeTab.editorState = editor.state;
            unchanged = activeTab.unchanged;
        }
        mainContent.classList.remove("unsaved");
    } else {
        mainContent.classList.add("unsaved");
    }
    renderEditorTabs();
}

async function checkConnected({chooseWorkflow = false} = {}) {
    if (chooseWorkflow || !workflow?.connectionStatus()) {
        let connType;

        // Prefer the last backend the user successfully connected with
        // (issue #373) so clicking Connect after a disconnect skips the
        // chooser. The connect dialog itself has a "back" link that calls
        // chooseAndShowConnect() if the user wants to switch workflows.
        const lastBackend = chooseWorkflow ? null : getLastBackend();
        if (lastBackend) {
            connType = lastBackend;
        } else {
            connType = await chooseConnection();
            if (!connType) {
                return false;
            }
        }
        if (!await loadWorkflow(connType)) {
            return false;
        }

        // Connect if we're local (Web Workflow Only)
        if (workflow.type === CONNTYPE.Web && isLocal() && workflow.host) {
            if (await workflowConnect()) {
                await checkReadOnly();
            }
        }

        if (!workflow.connectionStatus()) {
            // Display the appropriate connection dialog
            await workflow.showConnect(getDocState());
        }
        // Note: the Device Info dialog is now opened from loadEditor() so that
        // BLE/USB/Web all behave the same way after a fresh connect.
    }

    return !!workflow?.connectionStatus();
}

// Closes whatever connect dialog is open and re-opens the workflow chooser,
// then loads/connects to whichever workflow the user picks. Used by the
// "back" button inside each connect dialog (issue #373).
async function chooseAndShowConnect() {
    if (workflow && workflow.connectDialog && workflow.connectDialog.isOpen()) {
        workflow.connectDialog.close();
    }
    return await checkConnected({chooseWorkflow: true});
}

function getDocState() {
    return workflow.makeDocState(editor.state.doc.sliceString(0), unchanged);
}

async function workflowConnect() {
    let returnVal;
    if (!workflow) return false;

    if ((returnVal = await workflow.showBusy(workflow.connect())) instanceof Error) {
        await showMessage(`Unable to connect. ${returnVal.message}`);
        return false;
    }

    return true;
}

async function checkReadOnly() {
    const readOnly = await workflow.readOnly();
    btnSaveAs.forEach((element) => {
        element.disabled = readOnly;
    });
    btnSaveRun.forEach((element) => {
        element.disabled = readOnly;
    });
    if (readOnly instanceof Error) {
        await showMessage(readOnly);
        return false;
    } else if (readOnly) {
        // Concise connect-time notice that the filesystem is read-only,
        // with a link to the Learn guide for users who want the fix now.
        // The cause is the board's USB Mass Storage support being
        // enabled (the default on most boards) — saving from web
        // workflow stays blocked whether or not a host actively has
        // CIRCUITPY mounted.
        const learnUrl = "https://learn.adafruit.com/getting-started-with-web-workflow-using-the-code-editor/device-setup#disabling-usb-mass-storage-3125964";
        await showMessage(
            "Filesystem is read-only — you can browse files, but saving " +
            "will fail while USB Mass Storage is enabled on the board. " +
            `<a href="${learnUrl}" target="_blank" rel="noopener noreferrer">How to fix</a>.`
        );
    }
    return true;
}

/* Update the filename and update the UI */
function setFilename(path) {
    const activeTab = getActiveTab();
    if (activeTab) {
        activeTab.path = path;
        activeTab.editorState = editor.state;
    }
    currentEditorPath = path;
    updateFormatterButtonState(path);

    // Refresh the CodeMirror language plugin whenever the active file
    // changes — this is the single chokepoint that all filename
    // changes route through (Open File, New File, Save As, backend
    // load), so it's the right place to keep the language in sync.
    setEditorLanguageForPath(path);
    if (activeTab) {
        activeTab.editorState = editor.state;
    }

    if (path === null) {
        btnSave.forEach((b) => b.style.display = 'none');
    } else if (!workflow) {
        throw Error("Unable to set path when no workflow is loaded");
    } else {
        btnSave.forEach((b) => b.style.display = null);
    }
    if (workflow) {
        workflow.currentFilename = path;
    }
    renderEditorTabs();
}

async function chooseConnection() {
    // Don't allow more than one dialog
    if (connectionPromise) return;
    // Get the promise first
    connectionPromise = connectionType.open();

    // Disable any buttons in validBackends, but not in workflows
    let modal = connectionType.getModal();
    let buttons = modal.querySelectorAll("button");
    for (let button of buttons) {
        if (!getBackendWorkflow(button.value)) {
            button.disabled = true;
        }
    };

    // Wait for the user to click a button
    let connType = await connectionPromise;
    connectionPromise = null
    if (isValidBackend(connType)) {
        return getBackendWorkflow(connType);
    }

    // Outside of dialog was clicked
    return null;
}

// Dynamically Load a Workflow (where the magic happens)
async function loadWorkflow(workflowType = null) {
    let currentFilename = currentEditorPath;

    if (workflow && workflowType == null) {
        // Get the last workflow
        workflowType = workflow.type;
    }

    if (!(workflowType in workflows) && workflowType != CONNTYPE.None) {
        return false;
    }

    const nextWorkflow = workflows[workflowType] ?? null;
    if (workflow && nextWorkflow && workflow !== nextWorkflow
            && workflowType !== CONNTYPE.Web && isLocal() && !window.isSecureContext) {
        // The URL carries the active document. Retain the unload prompt if
        // navigating would discard unsaved edits in another tab.
        const preserveUnloadWarning = editorTabs.some(tab => tab.id !== activeEditorTabId && isTabDirty(tab));
        switchUrl("https://code.circuitpython.org", getDocState(), getWorkflowBackendName(workflowType),
            {preserveUnloadWarning});
        return false;
    }

    // Unload anything from the current workflow
    if (workflow != null) {
        if (nextWorkflow && workflow !== nextWorkflow) {
            await workflow.disconnectButtonHandler();
        }
        // Update Workflow specific UI elements
        await workflow.deinit();
    }

    if (workflowType != CONNTYPE.None) {
        // Is the requested workflow different than the currently loaded one?
        if (workflow != workflows[workflowType]) {
            console.log("Load different workflow");
            if (workflow) {
                currentFilename = workflow.currentFilename;
            }
            workflow = nextWorkflow;
            workflowSelection++;
            clearAiEditorHistory();
            lastWrite = null;
            const selection = workflowSelection;
            btnSaveAs.forEach(element => element.disabled = false);
            btnSaveRun.forEach(element => element.disabled = false);
            rememberLastBackend(workflowType);
            updateUIConnected(false);
            // Initialize the workflow
            await workflow.init({
                terminal: state.terminal,
                terminalTitle: terminalTitle,
                loadEditorFunc: () => workflowSelection === selection ? loadEditor() : undefined,
                debugLogFunc: debugLog,
                disconnectFunc: () => {
                    if (workflowSelection === selection) {
                        disconnectCallback();
                    }
                },
                isDirtyFunc: isDirty,
                setFilenameFunc: setFilename,
                saveFileFunc: path => saveFileContents(path, nextWorkflow, selection),
                loadFileFunc: loadFileContents,
                loadEditorContentsFunc: loadEditorContents,
                showMessageFunc: showMessage,
                currentFilename: currentFilename,
                showSerialFunc: showSerial,
                chooseConnectionFunc: chooseAndShowConnect,
            });
        } else {
            console.log("Reload workflow");
        }
    } else {
        console.log("Unload workflow");
        if (workflow != null) {
            // Update Workflow specific UI elements
            await workflow.disconnectButtonHandler();
        }
        // Unload workflow
        workflow = null;
        workflowSelection++;
        clearAiEditorHistory();
        lastWrite = null;
        updateUIConnected(false);
    }
    return true;
}

const hotkeyMap = [
    { key: "Mod-s", run: saveFile },
    { key: "Mod-o", run: openFile },
    { key: "Alt-n", run: newFile },
    { key: "Mod-r", run: saveRunFile },
];
// Extensions that are always present, regardless of file type. The
// per-file language extensions live in `languageCompartment` so they
// can be swapped at runtime (e.g. on Save As to a different
// extension).
const baseEditorExtensions = [
    basicSetup,
    keymap.of([indentWithTab]),
    keymap.of(hotkeyMap),
    indentUnit.of("    "),
    editorTheme,
    syntaxHighlighting(classHighlighter),
    EditorView.updateListener.of(onTextChange)
];

function buildEditorExtensions(path) {
    return [
        ...baseEditorExtensions,
        editorFontSizeCompartment.of(editorFontSizeTheme()),
        languageCompartment.of(languageExtensionsForPath(path)),
    ];
}

// Use the editor's function to check if anything has changed
function isDirty(tab = getActiveTab()) {
    if (!tab) {
        return false;
    }
    if (tab.id === activeEditorTabId && editor) {
        return unchanged !== editor.state.doc.length;
    }
    if (tab.unchanged == tab.editorState.doc.length) return false;
    return true;
}

function loadEditorContents(content, path = null, saved = true) {
    editor.setState(EditorState.create({
        doc: content,
        extensions: buildEditorExtensions(path)
    }));
    // Keep our tracked language path in sync with the fresh state's
    // compartment contents so the next setEditorLanguageForPath call
    // can correctly skip a no-op reconfigure.
    editorLanguagePath = path;
    unchanged = saved === true ? editor.state.doc.length : saved === false ? 0 : saved;
    const activeTab = getActiveTab();
    if (activeTab) {
        activeTab.editorState = editor.state;
        activeTab.unchanged = unchanged;
    }
    //console.log("doc length", unchanged);
}

async function showMessage(message) {
    return await messageDialog.open(message);
}

async function debugLog(msg) {
    if (debugMessageAnsi === null) {
        const colorCode = getCssVar('debug-message-color').trim();
        debugMessageAnsi = `\x1b[38;2;${parseInt(colorCode.slice(1,3),16)};${parseInt(colorCode.slice(3,5),16)};${parseInt(colorCode.slice(5,7),16)}m`;
    }
    state.terminal.writeln(''); // get a fresh line without any prior content (a '>>>' prompt might be there without newline)
    state.terminal.writeln(`${debugMessageAnsi}${msg}\x1b[0m`);
}

function setConnectionName(name) {
    connectionName.textContent = name;
    connectionName.title = name;
    connectionName.hidden = !name;
}

function updateUIConnected(isConnected) {
    const buttonState = getConnectButtonState(isConnected);
    const indicatorState = getConnectionIndicatorState(isConnected);
    const boardAddress = isConnected && workflow?.type === CONNTYPE.Web ? workflow.host : "";
    setConnectionName(boardAddress || "");

    if (indicatorState) {
        connectionIndicator.innerHTML = `<i class="${indicatorState.iconClass}"></i>`;
        connectionIndicator.setAttribute("aria-label", indicatorState.title);
        connectionIndicator.title = indicatorState.title;
        connectionIndicator.hidden = false;
        connectionIndicator.classList.toggle("connected", isConnected);
    } else {
        connectionIndicator.replaceChildren();
        connectionIndicator.removeAttribute("aria-label");
        connectionIndicator.removeAttribute("title");
        connectionIndicator.hidden = true;
        connectionIndicator.classList.remove("connected");
    }

    if (isConnected) {
        // Set to Connected State
        getConnectButtons().forEach((element) => {
            element.textContent = buttonState.label;
            element.setAttribute("aria-label", buttonState.label);
            element.title = buttonState.title;
            element.disabled = false;
        });
        if (workflow.showInfo !== undefined) {
            btnInfo.disabled = false;
        }
    } else {
        // Set to Disconnected State
        getConnectButtons().forEach((element) => {
            element.textContent = buttonState.label;
            element.setAttribute("aria-label", buttonState.label);
            element.title = buttonState.title;
            element.disabled = false;
        });
        btnInfo.disabled = true;
    }
}

window.onbeforeunload = () => {
    captureActiveEditorState();
    if (hasDirtyTabs()) {
        return "You have unsaved changed, exit anyways?";
    }
};

// Tracks whether we've already shown the post-connect Device Info dialog
// for the current workflow. Reset to false in disconnectCallback() so that
// a fresh connect always re-shows it, while silent reconnects (which also
// run loadEditor) do not.
let shownDeviceInfoForCurrentSession = false;

async function loadEditor() {
    let documentState = loadParameterizedContent();
    if (documentState) {
        loadFileContents(documentState.path, documentState.contents, documentState.pos);
        setSaved(!isDirty());
    }

    updateUIConnected(!!workflow?.connectionStatus());

    if (workflow?.type === CONNTYPE.Web && workflow.connectionStatus()) {
        const fileHelper = workflow.fileHelper;
        fileHelper.versionInfo().then(info => {
            if (workflow?.fileHelper === fileHelper && workflow.connectionStatus()
                    && typeof info?.board_name === "string" && info.board_name.trim()) {
                setConnectionName(info.board_name.trim());
            }
        }).catch(() => {
            // Keep the address if the board can't provide a name.
        });
    }

    // Show the Device Info dialog once per fresh connect, regardless of
    // workflow (Web / USB / BLE). This is where the firmware-update
    // suggestion (issue #357) is surfaced, so the user notices it just
    // after connecting without us introducing a new dialog.
    //
    // Fire-and-forget: we don't await the dialog because it stays open until
    // the user dismisses it, and we don't want to block the rest of the
    // post-connect flow (busy spinner, parameterized doc loading, etc.).
    if (!shownDeviceInfoForCurrentSession
            && workflow
            && workflow.showInfo
            && workflow.connectionStatus && workflow.connectionStatus()) {
        shownDeviceInfoForCurrentSession = true;
        Promise.resolve()
            .then(() => workflow.showInfo(getDocState()))
            .catch((err) => console.warn("Could not show device info dialog", err));
    }
}

var editor;
const MAX_SAVE_RETRIES = 3;
const SAVE_RETRY_DELAY_MS = 2000;
let saveInFlight = false;

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function matchingWriteOffset(previous, contents) {
    const limit = Math.min(previous.length, contents.length);
    let offset = 0;
    while (offset < limit && previous[offset] === contents[offset]) {
        offset++;
    }
    // BLE encodes the prefix and suffix separately as UTF-8.
    const lastCodeUnit = contents.charCodeAt(offset - 1);
    return lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff ? offset - 1 : offset;
}

// Save the File Contents and update the UI. Returns true on success, false
// on final failure (after all retries). Retries inline so callers (Save+Run,
// hotkeys, dialogs) can actually await the outcome -- previously this used
// a fire-and-forget setTimeout, which let Save+Run soft-restart the board
// before the PUT had succeeded (issue #460).
async function saveFileContents(path, savingWorkflow, selection) {
    if (workflow !== savingWorkflow || workflowSelection !== selection
            || !savingWorkflow.connectionStatus()) {
        return false;
    }
    if (saveInFlight) {
        // Re-entrant save (e.g. user mashing Ctrl-S / Save+Run). The first
        // call will report success/failure; the second would race the same
        // bytes onto the wire and confuse partialWrites bookkeeping.
        console.log("saveFileContents: already in flight, ignoring re-entry");
        return false;
    }
    saveInFlight = true;
    try {
        const fileHelper = savingWorkflow.fileHelper;
        const fileClient = savingWorkflow.partialWrites ? fileHelper.getFileClient() : null;
        const tab = getActiveTab();
        const tabPath = tab?.path;
        const doc = editor.state.doc;
        const contents = doc.sliceString(0);
        const saveContextIsCurrent = () => workflowSelection === selection
            && savingWorkflow.fileHelper === fileHelper && getActiveTab() === tab && tab?.path === tabPath;
        let offset = 0;
        if (fileClient && lastWrite?.fileHelper === fileHelper && lastWrite.path === path
                && lastWrite.fileChangeAttempts === fileClient.fileChangeAttempts) {
            offset = matchingWriteOffset(lastWrite.contents, contents);
        }
        // A failed write may have changed the destination. Retries start at zero.
        lastWrite = null;

        for (let attempt = 1; attempt <= MAX_SAVE_RETRIES; attempt++) {
            try {
                const attemptsBeforeWrite = fileClient?.fileChangeAttempts;
                const written = await savingWorkflow.writeFile(path, contents, offset);
                if (!saveContextIsCurrent()) {
                    return false;
                }
                if (written) {
                    if (fileClient && fileClient.fileChangeAttempts === attemptsBeforeWrite + 1) {
                        lastWrite = {fileHelper, path, contents, fileChangeAttempts: fileClient.fileChangeAttempts};
                    }
                    setFilename(path);
                    const saved = editor.state.doc === doc;
                    setSaved(saved);
                    return saved;
                }
                // writeFile returned a falsy value without throwing -- treat
                // as a soft failure and surface a message immediately.
                setSaved(false);
                await showMessage(`Saving file '${path}' failed.`);
                return false;
            } catch (e) {
                console.error(`write failed (attempt ${attempt} of ${MAX_SAVE_RETRIES})`, e, e.stack);
                if (!saveContextIsCurrent()) {
                    return false;
                }
                if (e instanceof BLEFileTransferTimeoutError) {
                    setSaved(false);
                    await showMessage(e.message);
                    return false;
                }
                offset = 0;
                // BLE and web file transfers tag explicit read-only
                // responses so saves can stop without retrying.
                if (e && e.writeProtected) {
                    setSaved(false);
                    if (savingWorkflow.type === CONNTYPE.Ble) {
                        await showMessage(
                            "The board's filesystem is read-only over Bluetooth. " +
                            "If USB storage is holding it, eject CIRCUITPY and disconnect USB data " +
                            "while keeping the board powered, or disable USB Mass Storage in boot.py and reset the board. " +
                            "Your edits are still here. Save again once the filesystem is writable."
                        );
                        return false;
                    }
                    const learnUrl = e.helpUrl || "https://learn.adafruit.com/getting-started-with-web-workflow-using-the-code-editor/device-setup#disabling-usb-mass-storage-3125964";
                    const learnLabel = e.helpLabel || "Disabling USB Mass Storage (Adafruit Learn)";
                    // MessageModal renders via innerHTML, so real markup
                    // (sections, list, link) is fine. Sections separate the
                    // 'what happened', 'why', and 'how to fix' so users can
                    // scan instead of parsing a wall of prose.
                    //
                    // We intentionally don't assert that a host has
                    // CIRCUITPY mounted: the board's filesystem becomes
                    // read-only to web workflow whenever USB Mass
                    // Storage is enabled on the board (the default for
                    // most CircuitPython boards), even on a power-only
                    // USB connection or a wall adapter. See #460 for
                    // the full discussion.
                    await showMessage(
                        `<p><strong>Could not save '${path}'.</strong></p>` +
                        `<p>The board's filesystem is in read-only mode for web workflow. ` +
                        `This happens whenever USB Mass Storage is enabled on the board ` +
                        `(the default for most CircuitPython boards), whether or not a ` +
                        `host computer is actively using it.</p>` +
                        `<p><strong>To fix:</strong></p>` +
                        `<ul style="margin: 0.25em 0 0.5em 1.25em; padding: 0;">` +
                            `<li>Disable USB Mass Storage in <code>boot.py</code>, then reset the board, <em>or</em></li>` +
                            `<li>If a computer has CIRCUITPY mounted, eject the drive and disconnect the USB data connection.</li>` +
                        `</ul>` +
                        `<p><em>Heads up:</em> disabling USB Mass Storage in <code>boot.py</code> means the CIRCUITPY drive won't appear on a host computer either — you'll edit through web workflow only. Many makers use a button or pin check in <code>boot.py</code> to choose between the two modes at startup.</p>` +
                        `<p><em>Note:</em> on macOS, ejecting the drive in Finder doesn't always release the board-side lock on its own.</p>` +
                        `<p><a href="${learnUrl}" target="_blank" rel="noopener noreferrer">${learnLabel}</a></p>` +
                        `<p>Your edits are still here — save again once the filesystem is writable.</p>`
                    );
                    return false;
                }
                if (attempt < MAX_SAVE_RETRIES) {
                    await sleep(SAVE_RETRY_DELAY_MS);
                    // A different connection or tab may now own the editor.
                    if (!saveContextIsCurrent() || !savingWorkflow.connectionStatus()
                            || editor.state.doc !== doc) {
                        return false;
                    }
                }
            }
        }
        // All retries exhausted. Leave the editor marked dirty so the user
        // knows the file on the board is still stale.
        setSaved(false);
        await showMessage(`Saving file '${path}' failed after multiple attempts. Check your connection and try again.`);
        return false;
    } finally {
        saveInFlight = false;
    }
}

// Load the File Contents and Path into the UI
function loadFileContents(path, contents, saved = true) {
    if (lastWrite?.path === path) {
        lastWrite = null;
    }
    const existingTab = findTabByPath(path);
    if (existingTab) {
        activateEditorTab(existingTab.id);
        console.log("Current File Changed to: " + workflow.currentFilename);
        return;
    } else if (getActiveTab() && getActiveTab().path === null && !isDirty() && editorTabs.length === 1) {
    } else {
        createEditorTab(path, contents, saved, true);
        console.log("Current File Changed to: " + workflow.currentFilename);
        return;
    }
    setFilename(path);
    loadEditorContents(contents, path, saved);
    if (saved === true) {
        setSaved(true);
    } else if (saved === false) {
        setSaved(false);
    } else {
        renderEditorTabs();
    }
    console.log("Current File Changed to: " + workflow.currentFilename);
}

async function onTextChange(update) {
    if (!update.docChanged) {
        return;
    }

    var hasGap = false;
    update.changes.desc.iterGaps(function(posA, posB, length) {
        // this are unchanged gaps.
        hasGap = true;
        if (posA != 0 && posB != 0) {
            return;
        } else if (posA == 0 && posB == 0) {
            unchanged = Math.min(length, unchanged);
        } else {
            unchanged = 0;
        }
    });
    // Everything has changed.
    if (!hasGap) {
        unchanged = 0;
    }

    const activeTab = getActiveTab();
    setSaved(false);
    if (activeTab) {
        activeTab.unchanged = unchanged;
        activeTab.editorState = update.state;
    }
}

function disconnectCallback() {
    // saveInFlight is intentionally not forced here -- the in-flight
    // saveFileContents loop checks connectionStatus() between retries and
    // exits cleanly on its own, then clears the flag in its finally block.
    shownDeviceInfoForCurrentSession = false;
    updateUIConnected(false);
}

editor = new EditorView({
    state: EditorState.create({
        doc: "",
        extensions: buildEditorExtensions(null)
    }),
    parent: document.querySelector('#editor')
});
createEditorTab(null, "", true, true);

function getCssVar(varName) {
    return window.getComputedStyle(document.body).getPropertyValue("--" + varName);
}

async function setupXterm() {
    state.terminal = new Terminal({
        fontSize: getEditorFontSize(),
        theme: {
            background: getCssVar('background-color'),
            foreground: getCssVar('terminal-text-color'),
            cursor: getCssVar('terminal-text-color'),
        }
    });

    state.terminal.loadAddon(new WebLinksAddon());

    state.terminal.open(document.getElementById('terminal'));
    state.terminal.onData(async (data) => {
        if (await checkConnected()) {
            // Route through the flush-guard wrapper so a user-typed Ctrl-D
            // right after a save waits for the host kernel to flush before
            // the device reads code.py. See issue #229.
            await workflow.serialTransmitWithFlushGuard(data);
        }
    });
}

function getBackend() {
    let backend = getUrlParam("backend");
    if (backend && isValidBackend(backend)) {
        return getBackendWorkflow(backend);
    } else if (isLocal()) {
        // Only auto-select Web Workflow when we're actually running on a
        // device (mdns/IP host serving /code/) or the user has supplied a
        // host= override. Bare localhost should fall through to the connect
        // dialog so the user can pick BLE/Serial/USB.
        if (isMdns() || isIp() || getUrlParam("host", false)) {
            return getBackendWorkflow("web");
        }
    }

    return null;
}

function loadParameterizedContent() {
    let documentState = getUrlParam("state");
    if (documentState) {
        documentState = JSON.parse(decodeURIComponent(documentState));
    }
    return documentState;
}

function applySettings() {
    // ----- Themes -----
    const theme = settings.getSetting('theme');
    // Remove all theme-[option] classes from body
    document.body.classList.forEach((className) => {
        if (className.startsWith('theme-')) {
            document.body.classList.remove(className);
        }
    });

    // Add the selected theme class
    document.body.classList.add(`theme-${theme}`);

    // Apply to EditorView.theme dark parameter
    editor.darkTheme = getCssVar('editor-theme-dark').trim() === '1';
    editor.dispatch({
        effects: editorFontSizeCompartment.reconfigure(editorFontSizeTheme()),
    });

    // Apply to xterm
    state.terminal.options.theme = {
        background: getCssVar('background-color'),
        foreground: getCssVar('terminal-text-color'),
        cursor: getCssVar('terminal-text-color'),
    };
    state.terminal.options.fontSize = getEditorFontSize();
    refitTerminal();

    debugMessageAnsi = null;

    // Note: Debug Message color is applied on next debug message or reload
    // I'm not sure how to go through the xterm's existing content and change escape sequences
    // Changing the CSS style reverts to the old style on terminal update/redraw

}

function editorStateForTab(tab) {
    return tab.id === activeEditorTabId ? editor.state : tab.editorState;
}

function captureOpenPythonTabs(activeTab) {
    const tabs = editorTabs.filter(tab => isPythonFilePath(tab.path));
    if (!tabs.length) throw new Error("Open a Python file or start a new document first.");
    const activeIndex = tabs.indexOf(activeTab);
    if (activeIndex > 0) tabs.unshift(...tabs.splice(activeIndex, 1));

    const targets = new Map();
    const files = tabs.map((tab, index) => {
        const id = String(index + 1);
        const {doc} = editorStateForTab(tab);
        targets.set(id, {tab, path: tab.path, doc});
        return {id, path: tab.path ?? getTabLabel(tab), source: doc.toString()};
    });
    const board = workflow?.connectionStatus() ? {workflow, fileHelper: workflow.fileHelper} : null;
    return {files, snapshot: {targets, selection: workflowSelection, board}};
}

function captureAiSource(includeOpenTabs = false) {
    const tab = getActiveTab();
    if (includeOpenTabs) return captureOpenPythonTabs(tab);
    if (!tab || !isPythonFilePath(tab.path)) {
        throw new Error("Open a Python file or start a new document first.");
    }
    const doc = editor.state.doc;
    return {source: doc.toString(), snapshot: {tab, path: tab.path, doc}};
}

function captureEmbeddedAiSource(includeOpenTabs = false) {
    if (workflow?.type !== CONNTYPE.Web || !workflow.connectionStatus()) {
        throw new Error("Connect to the Wi-Fi board before using AI.");
    }
    const captured = captureAiSource(includeOpenTabs);
    captured.snapshot.board = {workflow, fileHelper: workflow.fileHelper};
    return captured;
}

function verifyAiBoard(snapshot, signal) {
    signal.throwIfAborted();
    if (snapshot.board && (workflow !== snapshot.board.workflow
            || workflow.fileHelper !== snapshot.board.fileHelper || !workflow.connectionStatus())) {
        throw new Error("The board connection changed while the AI was working.");
    }
}

function verifyAiTarget(snapshot, signal) {
    verifyAiBoard(snapshot, signal);
    if (getActiveTab() !== snapshot.tab || snapshot.tab.path !== snapshot.path || editor.state.doc !== snapshot.doc) {
        throw new Error("The editor changed while the AI was working. Select Apply again to use the current code.");
    }
}

function aiReplacement(state, source) {
    const replacement = state.toText(source);
    if (replacement.eq(state.doc)) return null;
    return state.update({
        changes: {from: 0, to: state.doc.length, insert: replacement},
        annotations: isolateHistory.of("full"),
    });
}

function applyAiReplacement(tab, transaction) {
    // An empty replacement still needs to be saved to the device.
    const dirtyPosition = transaction.newDoc.length === 0 ? -1 : 0;
    if (tab.id === activeEditorTabId) {
        editor.dispatch(transaction);
        unchanged = dirtyPosition;
    }
    tab.editorState = transaction.state;
    tab.unchanged = dirtyPosition;
}

function showAiEdits() {
    renderEditorTabs();
    if (!document.getElementById("editor-page").classList.contains("active")) showEditor();
}

function recordAiEdit(changes, message) {
    return aiEditHistory.record(changes.map(({tab, transaction}) => ({
        tab, before: transaction.startState.doc, after: transaction.newDoc,
    })), message);
}

function aiEditOutcome(message, changed, entryId) {
    return {message, changed, entryId, history: aiEditHistory.snapshot()};
}

function clearAiEditorHistory() {
    aiEditHistory.clear();
    aiIntegrationPanel?.clearEditHistory();
}

function moveAiHistory(direction, signal) {
    signal?.throwIfAborted();
    return aiEditHistory.move(direction, changes => {
        const undoing = direction === "undo";
        const command = undoing ? undo : redo;
        // Prepare every CodeMirror transaction before updating any tab.
        const transactions = changes.map(({tab, before, after}) => {
            if (!editorTabs.includes(tab)) throw new Error("A tab from this AI edit has been closed.");
            const state = editorStateForTab(tab);
            let transaction;
            if (state.doc.eq(undoing ? after : before)) {
                command({state, dispatch: result => { transaction = result; }});
            }
            if (!transaction?.newDoc.eq(undoing ? before : after)) {
                throw new Error(`The history for ${getTabLabel(tab)} has changed. Review that tab before trying again.`);
            }
            return {tab, transaction};
        });
        for (const {tab, transaction} of transactions) applyAiReplacement(tab, transaction);
        showAiEdits();
    });
}

function applyAiWorkspace(snapshot, edits, signal) {
    verifyAiBoard(snapshot, signal);
    if (snapshot.selection !== workflowSelection || (!snapshot.board && workflow?.connectionStatus())) {
        throw new Error("The board connection changed while the AI was working.");
    }
    for (const {tab, path, doc} of snapshot.targets.values()) {
        if (!editorTabs.includes(tab) || tab.path !== path || editorStateForTab(tab).doc !== doc) {
            throw new Error("An open Python tab changed while the AI was working. Select Apply again to use the current code.");
        }
    }

    // Build every transaction before changing any tab so a stale or invalid batch cannot partially apply.
    const changes = edits.flatMap(({id, source}) => {
        const {tab} = snapshot.targets.get(id);
        const transaction = aiReplacement(editorStateForTab(tab), source);
        return transaction ? [{tab, transaction}] : [];
    });
    if (!changes.length) return aiEditOutcome("The AI returned no changes to the open Python tabs.", false);
    for (const {tab, transaction} of changes) applyAiReplacement(tab, transaction);
    showAiEdits();
    const names = changes.map(({tab}) => getTabLabel(tab));
    const coverage = changes.length < snapshot.targets.size
        ? ` (${changes.length} of ${snapshot.targets.size} shared tabs)` : "";
    const message = `Updated ${names.join(", ")} in the editor${coverage}.`;
    return aiEditOutcome(message, true, recordAiEdit(changes, message));
}

async function saveAiFileAs(snapshot, suggestedFilename, signal) {
    if (!await checkConnected()) return null;
    verifyAiTarget(snapshot, signal);
    const savingWorkflow = workflow;
    const selection = workflowSelection;
    const fileHelper = savingWorkflow.fileHelper;
    return savingWorkflow.saveFileAs({
        suggestedFilename,
        verifyTarget() {
            verifyAiTarget(snapshot, signal);
            if (workflow !== savingWorkflow || workflowSelection !== selection
                    || savingWorkflow.fileHelper !== fileHelper || !savingWorkflow.connectionStatus()) {
                throw new Error("The board connection changed during Save As. Select Apply again to retry.");
            }
        },
    });
}

async function applyAiResult(snapshot, result, signal) {
    if (snapshot.targets) return applyAiWorkspace(snapshot, result.edits, signal);
    let {source, format, saveAs} = result;
    verifyAiTarget(snapshot, signal);
    if (format) {
        try {
            source = await formatPythonSource(source ?? snapshot.doc.toString());
        } catch (error) {
            throw new Error(`Could not format the Python code. ${error.message || error}`);
        }
        verifyAiTarget(snapshot, signal);
    }

    const transaction = source === null ? null : aiReplacement(editor.state, source);
    let message = "";
    let entryId;
    if (transaction) {
        const {tab} = snapshot;
        applyAiReplacement(tab, transaction);
        showAiEdits();
        message = format ? "Formatted the Python code." : `Updated ${getTabLabel(tab)} in the editor.`;
        entryId = recordAiEdit([{tab, transaction}], message);
    } else if (format) message = "The code is already formatted.";
    else if (source !== null) message = "The AI returned the same code.";

    if (saveAs !== null) {
        const saveSnapshot = {...snapshot, doc: editor.state.doc};
        try {
            const path = await saveAiFileAs(saveSnapshot, saveAs, signal);
            const saveMessage = path ? `Saved as ${path}.` : "Save As closed.";
            return aiEditOutcome(message ? `${message} ${saveMessage}` : saveMessage, Boolean(entryId || path), entryId);
        } catch (error) {
            if (!entryId || signal.aborted) throw error;
            return aiEditOutcome(`${message} ${error.message || "Could not save the file."}`, true, entryId);
        }
    }
    return aiEditOutcome(message || "The AI returned no edit or editor command.", Boolean(entryId), entryId);
}

document.addEventListener('DOMContentLoaded', async (event) => {
    await setupXterm();
    applySettings();
    updateUIConnected(false);
    wireEmbeddedFooter({captureSource: captureEmbeddedAiSource, applyResult: applyAiResult,
        moveHistory: moveAiHistory, clearHistory: aiEditHistory.clear,
        mountSerialTracebacks(openExplanation) {
            return mountInlineTracebackActions(state.terminal, openExplanation);
        },
        mountControls(openHostedSettings) {
            openEmbeddedAiSettings = openHostedSettings;
        },
    });
    if (aiClient) {
        aiIntegrationPanel = createAiIntegrationPanel({
            captureSource: (_signal, includeOpenTabs) => captureAiSource(includeOpenTabs),
            applyResult: applyAiResult, moveHistory: moveAiHistory,
            openSettings: openAiKeySettings, client: aiClient,
        });
        mountInlineTracebackActions(state.terminal, aiIntegrationPanel.openTracebackExplanation);
        if (embeddedWifiEnabled()) mountEmbeddedWifiAi(aiClient, aiKeyDialog);
    }
    getConnectButtons().forEach((element) => {
        element.addEventListener('click', async function(e) {
            e.preventDefault();
            e.stopPropagation();
            // Check if we have an active connection
            if (workflow != null && workflow.connectionStatus()) {
                // If so, unload the current workflow
                await workflow.disconnectButtonHandler(null);
            } else if (isLocal() && workflow?.type === CONNTYPE.Web) {
                // Local Wi-Fi reconnect skips the dialog with the chooser link.
                await chooseAndShowConnect();
            } else {
                // If not, it should display the available connections
                await checkConnected();
            }
        });
    });

    // Check backend param and load appropriate type if specified
    let backend = getBackend();
    if (backend) {
        await loadWorkflow(backend);
        // If we don't have all the info we need to connect
        let returnVal = await workflow.parseParams();
        if (returnVal === true && workflow.type === CONNTYPE.Web && await workflowConnect()) {
            // We're connected, local, no errors, and using Web Workflow.
            // The Device Info dialog is opened from loadEditor() now, so we
            // just need to verify read-only state here.
            await checkReadOnly();
        } else {
            if (returnVal instanceof Error) {
                await showMessage(returnVal);
            } else {
                loadEditor();
                await workflow.showConnect(getDocState());
            }
        }
    } else if (embeddedWifiPreviewRequested()) {
        if (await loadWorkflow(CONNTYPE.Web)) {
            await workflow.showConnect(getDocState());
        }
    } else if (!localAi) {
        await checkConnected();
    }
});
