import state from './state.js'
import { loadSetting, saveSetting } from './common/utilities.js';

const btnModeEditor = document.getElementById('btn-mode-editor');
const btnModeSerial = document.getElementById('btn-mode-serial');

export const mainContent = document.getElementById('main-content');
const editorPage = document.getElementById('editor-page');
const serialPage = document.getElementById('serial-page');
const pageSeparator = document.getElementById('page-separator');
let aiPage = null;
let auxiliaryPages = null;
let serialAiSeparator = null;
let customSerialAiSplit = null;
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

function setAiVisible(visible, {remember = false} = {}) {
    if (!aiPage) return;
    aiPage.classList.toggle('active', visible);
    aiPage.hidden = !visible;
    if (remember) saveSetting(SETTING_AI_VISIBLE, visible);
}

// Keep the panel mounted so hiding it preserves its prompt and suggestion.
export function mountAiPanel(panel, onShow) {
    if (aiPage) throw new Error('The AI panel is already mounted.');
    aiPage = panel;
    aiPage.id = 'ai-page';
    setAiVisible(loadSetting(SETTING_AI_VISIBLE, false) === true);

    auxiliaryPages = document.createElement('div');
    auxiliaryPages.id = 'auxiliary-pages';
    serialPage.before(auxiliaryPages);
    serialAiSeparator = createSerialAiSeparator();
    auxiliaryPages.append(serialPage, serialAiSeparator, aiPage);

    btnModeAi = document.createElement('button');
    btnModeAi.type = 'button';
    btnModeAi.id = 'btn-mode-ai';
    btnModeAi.className = 'mode-button';
    btnModeAi.textContent = 'AI';
    btnModeAi.setAttribute('aria-controls', aiPage.id);
    btnModeAi.title = 'Show or hide the AI panel';
    btnModeAi.addEventListener('click', toggleAi);
    btnModeSerial.after(btnModeAi);
    document.getElementById('footer-bar').classList.add('has-ai-panel');
    updatePageLayout();
    if (isAiVisible()) onShow?.();

    function show() {
        if (isAiVisible()) return;
        setAiVisible(true, {remember: true});
        updatePageLayout(UPDATE_TYPE_AI);
        onShow?.();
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

function getSerialAiSplit() {
    return customSerialAiSplit ?? (mainContent.offsetWidth < NARROW_LAYOUT_WIDTH ? 0.6 : 0.5);
}

function renderSerialAiSplit() {
    const share = getSerialAiSplit();
    auxiliaryPages.style.setProperty('--serial-ai-split', share);
    serialAiSeparator.setAttribute('aria-valuenow', String(Math.round(share * 100)));
}

function createSerialAiSeparator() {
    const separator = document.createElement('div');
    separator.id = 'serial-ai-separator';
    separator.hidden = true;
    separator.tabIndex = 0;
    separator.title = 'Drag to resize Serial and AI';
    separator.setAttribute('role', 'separator');
    separator.setAttribute('aria-label', 'Resize Serial and AI panels');
    separator.setAttribute('aria-orientation', 'horizontal');
    separator.setAttribute('aria-controls', serialPage.id);
    separator.setAttribute('aria-valuemin', String(MINIMUM_STACK_SHARE * 100));
    separator.setAttribute('aria-valuemax', String((1 - MINIMUM_STACK_SHARE) * 100));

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
        const availableHeight = auxiliaryPages.clientHeight - separator.offsetHeight;
        if (availableHeight <= 0) return;
        const position = event.clientY - auxiliaryPages.getBoundingClientRect().top - grabOffset;
        setSplit(position / availableHeight);
    });
    separator.addEventListener('lostpointercapture', event => {
        if (event.pointerId === pointer) pointer = null;
    });
    separator.addEventListener('keydown', event => {
        const share = getSerialAiSplit();
        const steps = {
            ArrowUp: share - 0.05,
            ArrowDown: share + 0.05,
            Home: MINIMUM_STACK_SHARE,
            End: 1 - MINIMUM_STACK_SHARE,
        };
        if (!Object.hasOwn(steps, event.key)) return;
        event.preventDefault();
        setSplit(steps[event.key]);
    });

    function setSplit(share) {
        customSerialAiSplit = Math.max(MINIMUM_STACK_SHARE, Math.min(1 - MINIMUM_STACK_SHARE, share));
        renderSerialAiSplit();
        refitTerminal();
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
        editorPage.classList.toggle('active');
        saveSetting(SETTING_EDITOR_VISIBLE, isEditorVisible());
        updatePageLayout(UPDATE_TYPE_EDITOR);
    }
    setupPanelFocusHandlers();
    setActivePanel(editorPage);
}

async function toggleSerial() {
    if (isEditorVisible() || isAiVisible()) {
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

    // On a phone, Editor and the auxiliary column share a single viewport.
    // Serial and AI can still appear together inside that column.
    if (isAiVisible() && narrow) {
        if (updateType === UPDATE_TYPE_EDITOR && isEditorVisible()) {
            serialPage.classList.remove('active');
            setAiVisible(false, {remember: true});
        } else {
            editorPage.classList.remove('active');
        }
    }

    mainContent.classList.toggle('ai-layout', isAiVisible());
    if (auxiliaryPages) {
        const stacked = isAiVisible() && isSerialVisible();
        serialAiSeparator.hidden = !stacked;
        auxiliaryPages.classList.toggle('has-serial-ai-split', stacked);
        if (stacked) renderSerialAiSplit();
        auxiliaryPages.style.width = null;
        auxiliaryPages.style.flex = null;
    }

    if (isAiVisible()) {
        editorPage.style.width = null;
        editorPage.style.flex = null;
        serialPage.style.width = null;
        serialPage.style.flex = null;
        const split = !narrow && isEditorVisible();
        pageSeparator.classList.toggle('active', split);
        if (split) sizeSplitPanels(auxiliaryPages);
        updateModeButtons();
        if (isSerialVisible()) refitTerminal();
        return;
    }

    // If both are visible, show the separator
    if (isEditorVisible() && isSerialVisible()) {
        pageSeparator.classList.add('active');
    } else {
        pageSeparator.classList.remove('active');
        editorPage.style.width = null;
        editorPage.style.flex = null;
        serialPage.style.width = null;
        serialPage.style.flex = null;
        updateModeButtons();
        if (isSerialVisible()) refitTerminal();
        return;
    }

    // Mobile layout, so only show one or the other
    if (narrow) {
        // Prioritize based on the update type
        if (updateType == UPDATE_TYPE_EDITOR && isEditorVisible()) {
            serialPage.classList.remove('active');
        } else if (updateType == UPDATE_TYPE_SERIAL && isSerialVisible()) {
            editorPage.classList.remove('active');
        }

        // Make sure the separator is hidden for mobile
        pageSeparator.classList.remove('active');
        editorPage.style.width = null;
        editorPage.style.flex = null;
        serialPage.style.width = null;
        serialPage.style.flex = null;
    } else {
        sizeSplitPanels(serialPage);
    }

    updateModeButtons();

    if (isSerialVisible()) {
        refitTerminal();
    }
}

function sizeSplitPanels(rightPanel) {
    const availableWidth = mainContent.offsetWidth - pageSeparator.offsetWidth;
    editorPage.style.width = (availableWidth * editorSplitRatio) + 'px';
    editorPage.style.flex = 'none';
    rightPanel.style.width = (availableWidth * (1 - editorSplitRatio)) + 'px';
    rightPanel.style.flex = 'none';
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

                // Measure the actual terminal viewport, including stacked AI and plotter layouts.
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
    updatePageLayout(isAiVisible() ? UPDATE_TYPE_AI : UPDATE_TYPE_EDITOR);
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
        btnModeEditor.classList.remove('active');
        updatePageLayout();
        stopResize();
        return;
    } else if (ratio > 1 - hidingThreshold) {
        serialPage.classList.remove('active');
        if (isAiVisible()) setAiVisible(false, {remember: true});
        btnModeSerial.classList.remove('active');
        updatePageLayout();
        stopResize();
        return;
    } else if (ratio < minimumThreshold || ratio > 1 - minimumThreshold) {
        return;
    }
    editorSplitRatio = (position - gap / 2) / (w - gap);
    sizeSplitPanels(isAiVisible() ? auxiliaryPages : serialPage);
    if (isSerialVisible()) refitTerminal();
}

// For the moment, we're going to just use this to keep track of the shown and hidden states
// of the terminal and editor (possibly plotter)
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

    // Make sure at lest one is visible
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
