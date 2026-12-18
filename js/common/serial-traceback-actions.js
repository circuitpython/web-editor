import {readRecentSerialTracebacks} from "./serial-traceback.js";

function exceptionColumns(buffer, row, name, columns) {
    const line = buffer.getLine(row);
    const cell = buffer.getNullCell();
    let width = 0;
    let length = 0;
    while (width < columns && length < name.length) {
        const character = line.getCell(width, cell);
        if (!character?.getChars()) break;
        width += character.getWidth();
        length += character.getChars().length;
    }
    return width;
}

export function mountInlineTracebackActions(terminal, openExplanation) {
    // xterm decorations keep the clickable underline attached to its text as it scrolls.
    terminal.options.allowProposedApi = true;
    let actions = [];

    function update() {
        const buffer = terminal.buffer.active;
        const previous = new Map(actions.filter(action => !action.marker.isDisposed)
            .map(action => [action.marker.line, action]));
        actions = [];
        for (const {traceback, error, startRow} of buffer.type === "normal" ? readRecentSerialTracebacks(buffer) : []) {
            const name = error.split(":", 1)[0].trimEnd();
            const width = exceptionColumns(buffer, startRow, name, terminal.cols);
            const existing = previous.get(startRow);
            if (existing?.traceback === traceback && existing.width === width) {
                previous.delete(startRow);
                actions.push(existing);
                continue;
            }
            if (!width) continue;
            const marker = terminal.registerMarker(startRow - buffer.baseY - buffer.cursorY);
            if (!marker) continue;
            const decoration = terminal.registerDecoration({marker, width, layer: "top"});
            if (!decoration) {
                marker.dispose();
                continue;
            }
            // The terminal still renders the actual exception name underneath this control.
            const button = document.createElement("button");
            button.type = "button";
            button.className = "btn-explain-serial-error";
            button.setAttribute("aria-label", `Explain ${name}`);
            button.title = `Explain ${name}`;
            button.onmousedown = event => event.stopPropagation();
            button.onclick = () => openExplanation(traceback);
            decoration.onRender(element => {
                if (button.parentElement !== element) element.append(button);
            });
            actions.push({marker, width, traceback});
        }
        for (const {marker} of previous.values()) marker.dispose();
    }

    const listeners = [terminal.onWriteParsed(update), terminal.onResize(update), terminal.buffer.onBufferChange(update)];
    update();
    return () => {
        for (const listener of listeners) listener.dispose();
        for (const {marker} of actions) marker.dispose();
    };
}
