import state from './state.js'
import { loadSetting, saveSetting } from './common/utilities.js';

const btnModeEditor = document.getElementById('btn-mode-editor');
const btnModeSerial = document.getElementById('btn-mode-serial');

export const mainContent = document.getElementById('main-content');
const editorPage = document.getElementById('editor-page');
const serialPage = document.getElementById('serial-page');
const pageSeparator = document.getElementById('page-separator');
let aiPage = null;
let editorPages = null;
let editorAiSeparator = null;
let customEditorAiSplit = null;
let onAiShow = null;
let editorPaneBeforeSerial = null;
let serialHiddenForNarrow = false;
let btnModeAi = null;
let editorSplitRatio = 0.5;
let terminalRefitPending = false;

const SETTING_EDITOR_VISIBLE = "editor-visible";
const SETTING_TERMINAL_VISIBLE = "terminal-visible";
const SETTING_AI_VISIBLE = "ai-visible";

const UPDATE_TYPE_EDITOR = 1;
const UPDATE_TYPE_SERIAL = 2;
const UPDATE_TYPE_AI = 3;

const MINIMUM_COLS = 2;
const MINIMUM_ROWS = 1;
const MINIMUM_STACK_SHARE = 0.2;
const MINIMUM_AI_STACK_HEIGHT = 96;
const NARROW_LAYOUT_WIDTH = 768;

function isEditorVisible() {
    return editorPage.classList.contains('active');
}

function isSerialVisible() {
    return serialPage.classList.contains('active');
}

function isAiVisible() {
    return !!aiPage && aiPage.classList.contains('active');
}

function isEditorPaneVisible() {
    return isEditorVisible() || isAiVisible();
}

function setAiVisible(visible, {remember = false} = {}) {
    if (!aiPage) return;
    const opening = visible && !isAiVisible();
    aiPage.classList.toggle('active', visible);
    aiPage.hidden = !visible;
    if (remember) saveSetting(SETTING_AI_VISIBLE, visible);
    if (opening) onAiShow?.();
}

function restoreEditorPane() {
    if (!editorPaneBeforeSerial) return false;
    const {editor, ai} = editorPaneBeforeSerial;
    editorPaneBeforeSerial = null;
    editorPage.classList.toggle('active', editor);
    setAiVisible(ai);
    return true;
}

function restoreEditorForAi() {
    if (restoreEditorPane()) return;
    if (mainContent.offsetWidth < NARROW_LAYOUT_WIDTH && isSerialVisible()
            && loadSetting(SETTING_EDITOR_VISIBLE, true)) {
        editorPage.classList.add('active');
    }
}

// Keep the panel mounted so hiding it preserves its prompt and suggestion.
export function mountAiPanel(panel, onShow) {
    if (aiPage) throw new Error('The AI panel is already mounted.');
    aiPage = panel;
    aiPage.id = 'ai-page';
    onAiShow = onShow;

    editorPages = document.createElement('div');
    editorPages.id = 'editor-pages';
    editorPage.before(editorPages);
    editorAiSeparator = createEditorAiSeparator();
    editorPages.append(editorPage, editorAiSeparator, aiPage);
    new ResizeObserver(renderEditorAiSplit).observe(editorPage);

    btnModeAi = document.createElement('button');
    btnModeAi.type = 'button';
    btnModeAi.id = 'btn-mode-ai';
    btnModeAi.className = 'mode-button';
    btnModeAi.textContent = 'AI';
    btnModeAi.setAttribute('aria-controls', aiPage.id);
    btnModeAi.title = 'Show or hide the AI panel';
    btnModeAi.addEventListener('click', toggleAi);
    btnModeEditor.after(btnModeAi);
    document.getElementById('footer-bar').classList.add('has-ai-panel');
    const savedVisible = loadSetting(SETTING_AI_VISIBLE, false) === true;
    if (savedVisible) restoreEditorForAi();
    setAiVisible(savedVisible);
    updatePageLayout();

    function show() {
        if (isAiVisible()) return;
        restoreEditorForAi();
        setAiVisible(true, {remember: true});
        updatePageLayout(UPDATE_TYPE_AI);
    }

    function hide() {
        setAiVisible(false, {remember: true});
        if (!isEditorVisible() && !isSerialVisible()) editorPage.classList.add('active');
        updatePageLayout();
    }

    function toggleAi() {
        if (isAiVisible()) hide();
        else show();
    }

    return {show, hide, toggle: toggleAi};
}

function getEditorAiHeight() {
    return editorPages.clientHeight - editorAiSeparator.offsetHeight;
}

function getMaximumEditorShare(height) {
    return Math.max(MINIMUM_STACK_SHARE, 1 - MINIMUM_AI_STACK_HEIGHT / height);
}

function renderEditorAiSplit() {
    if (editorAiSeparator.hidden) return;
    const height = getEditorAiHeight();
    if (height <= 0) return;
    const maximum = getMaximumEditorShare(height);
    const measuredShare = editorPage.getBoundingClientRect().height / height;
    const share = Math.max(MINIMUM_STACK_SHARE, Math.min(maximum, customEditorAiSplit ?? measuredShare));
    if (customEditorAiSplit !== null) {
        editorPages.style.setProperty('--ai-panel-height',
            `calc((100% - var(--editor-ai-separator-size)) * ${1 - share})`);
    }
    editorAiSeparator.setAttribute('aria-valuemax', String(Math.round(maximum * 100)));
    editorAiSeparator.setAttribute('aria-valuenow', String(Math.round(share * 100)));
}

function createEditorAiSeparator() {
    const separator = document.createElement('div');
    separator.id = 'editor-ai-separator';
    separator.hidden = true;
    separator.tabIndex = 0;
    separator.title = 'Drag to resize the editor and AI panel';
    separator.setAttribute('role', 'separator');
    separator.setAttribute('aria-label', 'Resize the editor and AI panel');
    separator.setAttribute('aria-orientation', 'horizontal');
    separator.setAttribute('aria-controls', editorPage.id);
    separator.setAttribute('aria-valuemin', String(MINIMUM_STACK_SHARE * 100));

    let pointer = null;
    let grabOffset = 0;
    separator.addEventListener('pointerdown', event => {
        if (event.button !== 0 || pointer !== null) return;
        event.preventDefault();
        separator.focus({preventScroll: true});
        separator.setPointerCapture(event.pointerId);
        pointer = event.pointerId;
        grabOffset = event.clientY - separator.getBoundingClientRect().top;
    });
    separator.addEventListener('pointermove', event => {
        if (event.pointerId !== pointer || separator.hidden) return;
        const availableHeight = getEditorAiHeight();
        if (availableHeight <= 0) return;
        const position = event.clientY - editorPages.getBoundingClientRect().top - grabOffset;
        setSplit(position / availableHeight, availableHeight);
    });
    separator.addEventListener('lostpointercapture', event => {
        if (event.pointerId === pointer) pointer = null;
    });
    separator.addEventListener('keydown', event => {
        const height = getEditorAiHeight();
        if (height <= 0) return;
        const share = editorPage.getBoundingClientRect().height / height;
        const steps = {
            ArrowUp: share - 0.05,
            ArrowDown: share + 0.05,
            Home: MINIMUM_STACK_SHARE,
            End: getMaximumEditorShare(height),
        };
        if (!Object.hasOwn(steps, event.key)) return;
        event.preventDefault();
        setSplit(steps[event.key], height);
    });

    function setSplit(share, height) {
        customEditorAiSplit = Math.max(MINIMUM_STACK_SHARE, Math.min(getMaximumEditorShare(height), share));
        renderEditorAiSplit();
    }

    return separator;
}

function setupPanelFocusHandlers() {
    // Removing existing handlers to avoid duplicates
    serialPage.removeEventListener('click', handleActivePanel);
    editorPage.removeEventListener('click', handleActivePanel);

    // Adding new handlers
    serialPage.addEventListener('click', handleActivePanel);
    editorPage.addEventListener('click', handleActivePanel);
}

function handleActivePanel(event) {
    const panel = event.currentTarget;
    setActivePanel(panel);
}

function setActivePanel(panel) {
    editorPage.classList.remove('focused-panel');
    serialPage.classList.remove('focused-panel');

    if (panel === serialPage && isSerialVisible()) {
        // Serial panel requested and visible
        serialPage.classList.add('focused-panel');
    } else if (panel === editorPage && isEditorVisible()) {
        // Editor panel requested and visible
        editorPage.classList.add('focused-panel');
    } else {
        // Requested panel is not visible, set other panel as focused
        if (isEditorVisible()) {
            editorPage.classList.add('focused-panel');
        } else {
            serialPage.classList.add('focused-panel');
        }
    }
}

async function toggleEditor() {
    if (isSerialVisible() || isAiVisible()) {
        if (restoreEditorPane()) editorPage.classList.add('active');
        else editorPage.classList.toggle('active');
        saveSetting(SETTING_EDITOR_VISIBLE, isEditorVisible());
        updatePageLayout(UPDATE_TYPE_EDITOR);
    }
    setupPanelFocusHandlers();
    setActivePanel(editorPage);
}

async function toggleSerial() {
    if (isEditorPaneVisible()) {
        serialPage.classList.toggle('active');
        saveSetting(SETTING_TERMINAL_VISIBLE, isSerialVisible());
        updatePageLayout(UPDATE_TYPE_SERIAL);
    }
    setupPanelFocusHandlers();
    setActivePanel(serialPage);
}

btnModeEditor.removeEventListener('click', toggleEditor);
btnModeEditor.addEventListener('click', toggleEditor);

btnModeSerial.removeEventListener('click', toggleSerial);
btnModeSerial.addEventListener('click', toggleSerial);

// Show the editor panel if hidden
export function showEditor() {
    restoreEditorPane();
    editorPage.classList.add('active');
    updatePageLayout(UPDATE_TYPE_EDITOR);
}

// Show the serial panel if hidden
export function showSerial() {
    serialPage.classList.add('active');
    updatePageLayout(UPDATE_TYPE_SERIAL);
}

function updateModeButtons() {
    // Match the button state to the panel state to avoid getting out of sync
    if (isEditorVisible()) {
        btnModeEditor.classList.add('active');
    } else {
        btnModeEditor.classList.remove('active');
    }

    if (isSerialVisible()) {
        btnModeSerial.classList.add('active');
    } else {
        btnModeSerial.classList.remove('active');
    }
    btnModeEditor.setAttribute('aria-controls', editorPage.id);
    btnModeEditor.setAttribute('aria-pressed', String(isEditorVisible()));
    btnModeSerial.setAttribute('aria-controls', serialPage.id);
    btnModeSerial.setAttribute('aria-pressed', String(isSerialVisible()));
    if (btnModeAi) {
        btnModeAi.classList.toggle('active', isAiVisible());
        btnModeAi.setAttribute('aria-pressed', String(isAiVisible()));
    }
}

// update type is used to indicate which button was clicked
function updatePageLayout(updateType) {
    const narrow = mainContent.offsetWidth < NARROW_LAYOUT_WIDTH;

    // On a phone, show one column at a time. Switching to Serial temporarily
    // hides both panes in the editor column without changing their settings.
    if (narrow && isSerialVisible()) {
        if (updateType === UPDATE_TYPE_SERIAL) {
            serialHiddenForNarrow = false;
            if (isEditorPaneVisible()) {
                if (editorPages) editorPaneBeforeSerial = {editor: isEditorVisible(), ai: isAiVisible()};
                editorPage.classList.remove('active');
                setAiVisible(false);
            }
        } else if (isEditorPaneVisible()) {
            serialHiddenForNarrow = !!editorPages;
            serialPage.classList.remove('active');
        }
    } else if (!narrow) {
        restoreEditorPane();
        if (serialHiddenForNarrow) {
            serialPage.classList.add('active');
            serialHiddenForNarrow = false;
        }
    }

    mainContent.classList.toggle('ai-layout', isAiVisible());
    if (editorPages) {
        const stacked = isEditorVisible() && isAiVisible();
        editorAiSeparator.hidden = !stacked;
        editorPages.classList.toggle('has-editor-ai-split', stacked);
    }
    for (const panel of [editorPage, serialPage, editorPages].filter(Boolean)) {
        panel.style.width = null;
        panel.style.flex = null;
    }
    const split = !narrow && isEditorPaneVisible() && isSerialVisible();
    pageSeparator.classList.toggle('active', split);
    if (split) sizeSplitPanels();
    if (editorAiSeparator) renderEditorAiSplit();
    updateModeButtons();

    if (isSerialVisible()) {
        refitTerminal();
    }
}

function sizeSplitPanels() {
    const availableWidth = mainContent.offsetWidth - pageSeparator.offsetWidth;
    const leftPanel = isAiVisible() ? editorPages : editorPage;
    leftPanel.style.width = (availableWidth * editorSplitRatio) + 'px';
    leftPanel.style.flex = 'none';
    serialPage.style.width = (availableWidth * (1 - editorSplitRatio)) + 'px';
    serialPage.style.flex = 'none';
}

export function refitTerminal() {
    // Custom function to replace the terminal refit function as it was a bit buggy

    // Re-fitting the terminal requires a full re-layout of the DOM which can be tricky to time right.
    // see https://www.macarthur.me/posts/when-dom-updates-appear-to-be-asynchronous
    if (terminalRefitPending) return;
    terminalRefitPending = true;
    window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
            window.requestAnimationFrame(() => {
                terminalRefitPending = false;
                const cell = state.terminal?._core?._renderService?.dimensions?.css?.cell;
                const terminalElement = document.getElementById('terminal');
                if (!isSerialVisible() || !cell?.height || !cell?.width || !terminalElement?.clientHeight) return;
                const TERMINAL_ROW_HEIGHT = cell.height;
                const TERMINAL_COL_WIDTH = cell.width;

                // Measure the actual terminal viewport, including the plotter layout.
                const terminalHeight = terminalElement.clientHeight;
                const terminalWidth = terminalElement.clientWidth;
                let xterm_screen = document.querySelector('.xterm-screen');
                if (xterm_screen) {
                    let cols = Math.floor(terminalWidth / TERMINAL_COL_WIDTH);
                    let rows = Math.floor(terminalHeight / TERMINAL_ROW_HEIGHT);
                    if (cols < MINIMUM_COLS) {
                        cols = MINIMUM_COLS;
                    }
                    if (rows < MINIMUM_ROWS) {
                        rows = MINIMUM_ROWS;
                    }
                    xterm_screen.style.width = (cols * TERMINAL_COL_WIDTH) + 'px';
                    xterm_screen.style.height = (rows * TERMINAL_ROW_HEIGHT) + 'px';
                    let xterm_rows = document.querySelector('.xterm-rows');
                    if (xterm_rows) {
                        xterm_rows.style.height = (rows * TERMINAL_ROW_HEIGHT) + 'px';
                    }
                    state.terminal.resize(cols, rows);
                }
            });
        });
    });
}

// Fix the viewport height for mobile devices by setting
// the --vh css variable to 1% of the window inner height
function fixViewportHeight(e) {
    let vh = window.innerHeight * 0.01;
    document.documentElement.style.setProperty('--vh', `${vh}px`);
    updatePageLayout(UPDATE_TYPE_EDITOR);
}

// Resize the panes when the separator is moved
function resizePanels(e) {
    const w = mainContent.offsetWidth;
    const gap = pageSeparator.offsetWidth;
    const position = e.clientX - mainContent.getBoundingClientRect().left;
    const ratio = position / w;
    const hidingThreshold = 0.1;
    const minimumThreshold = 0.2;
    if (ratio < hidingThreshold) {
        editorPage.classList.remove('active');
        if (isAiVisible()) setAiVisible(false, {remember: true});
        btnModeEditor.classList.remove('active');
        updatePageLayout();
        stopResize();
        return;
    } else if (ratio > 1 - hidingThreshold) {
        serialPage.classList.remove('active');
        btnModeSerial.classList.remove('active');
        updatePageLayout();
        stopResize();
        return;
    } else if (ratio < minimumThreshold || ratio > 1 - minimumThreshold) {
        return;
    }
    editorSplitRatio = (position - gap / 2) / (w - gap);
    sizeSplitPanels();
    if (isSerialVisible()) refitTerminal();
}

// Load Editor and Serial before the optional AI panel is mounted.
function loadPanelSettings() {
    // Load all saved settings or defaults
    // Update the terminal first
    if (loadSetting(SETTING_EDITOR_VISIBLE, true)) {
        editorPage.classList.add('active');
    } else {
        editorPage.classList.remove('active');
    }

    if (loadSetting(SETTING_TERMINAL_VISIBLE, false)) {
        serialPage.classList.add('active');
    } else {
        serialPage.classList.remove('active');
    }

    // Make sure at least one is visible.
    if (!isEditorVisible() && !isSerialVisible()) {
        editorPage.classList.add('active');
    }

    updatePageLayout(UPDATE_TYPE_SERIAL);
}

function stopResize(e) {
    window.removeEventListener('mousemove', resizePanels, false);
    window.removeEventListener('mouseup', stopResize, false);
}

pageSeparator.addEventListener('mousedown', async function (e) {
    window.addEventListener('mousemove', resizePanels, false);
    window.addEventListener('mouseup', stopResize, false);
});

fixViewportHeight();
window.addEventListener("resize", fixViewportHeight);
loadPanelSettings();
setupPanelFocusHandlers();
setActivePanel(editorPage);
