import {MAX_AI_TRACEBACK_BYTES, readAiTraceback} from "./ai-integration-result.js";

const MAX_RECENT_ROWS = 240;
const HEADER = "Traceback (most recent call last):";
const FRAME = /^ +File ".*", line \d+(?:, in .+)?$/;
const EXCEPTION = /^[_\p{ID_Start}][\p{ID_Continue}]*(?:\.[_\p{ID_Start}][\p{ID_Continue}]*)*(?::.*)?[ \t]*$/u;
const UNFRAMED_EXCEPTION = /^(?:\w*(?:Error|Exception)|KeyboardInterrupt|SystemExit|GeneratorExit|Stop(?:Async)?Iteration)(?::|[ \t]*$)/;

function* recentCompleteLines(buffer) {
    const cursor = Math.min(buffer.baseY + buffer.cursorY, buffer.length);
    const first = Math.max(0, cursor - MAX_RECENT_ROWS);
    // A wrapped row at the cursor also leaves its preceding rows incomplete.
    let skipPartial = Boolean(buffer.getLine(cursor)?.isWrapped);
    let endRow;
    let chunks = [];
    let length = 0;
    for (let index = cursor - 1; index >= first; index--) {
        const row = buffer.getLine(index);
        if (!row) return;
        if (skipPartial) {
            skipPartial = row.isWrapped;
            continue;
        }
        endRow ??= index;
        const text = row.translateToString(true);
        length += text.length;
        if (length <= MAX_AI_TRACEBACK_BYTES) chunks.push(text);
        if (row.isWrapped) continue;
        yield {text: length <= MAX_AI_TRACEBACK_BYTES ? chunks.reverse().join("") : null, startRow: index, endRow};
        endRow = undefined;
        chunks = [];
        length = 0;
    }
}

// Oldest to newest. startRow and endRow are the zero-based xterm buffer
// indexes of the first and last physical rows of the exception summary.
export function readRecentSerialTracebacks(buffer) {
    const tracebacks = [];
    let exception = null;
    let frames = [];
    let hasFrame = false;
    let length = 0;
    for (const {text, startRow, endRow} of recentCompleteLines(buffer)) {
        if (text === HEADER && exception && (hasFrame || (!frames.length && UNFRAMED_EXCEPTION.test(exception.text)))
                && HEADER.length + 1 + length <= MAX_AI_TRACEBACK_BYTES) {
            try {
                const traceback = readAiTraceback([HEADER, ...frames.reverse(), exception.text].join("\n"));
                tracebacks.push({traceback, error: exception.text, startRow: exception.startRow, endRow: exception.endRow});
            } catch {
                // Keep scanning for earlier tracebacks if this one exceeds the UTF-8 limit.
            }
        }
        if (exception && text && /^[ \t]+\S/.test(text)) {
            hasFrame ||= FRAME.test(text);
            length += 1 + text.length;
            if (length <= MAX_AI_TRACEBACK_BYTES) frames.push(text);
            continue;
        }
        exception = text && EXCEPTION.test(text) ? {text, startRow, endRow} : null;
        frames = [];
        hasFrame = false;
        length = exception?.text.length ?? 0;
    }
    return tracebacks.reverse();
}
