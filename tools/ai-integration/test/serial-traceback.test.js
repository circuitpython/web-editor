import assert from "node:assert/strict";
import test from "node:test";
import {readRecentSerialTracebacks} from "../../../js/common/serial-traceback.js";

const header = "Traceback (most recent call last):";
const frame = '  File "code.py", line 11, in <module>';
const firstError = "ModuleNotFoundError: no module named 'missing'";

function buffer(completed, current = "", baseY = 0) {
    const rows = [...completed, current].map(line => {
        const [text, isWrapped = false] = typeof line === "string" ? [line] : line;
        return {isWrapped, translateToString: () => text};
    });
    return {
        length: rows.length,
        baseY,
        cursorY: completed.length - baseY,
        getLine: index => rows[index],
    };
}

test("finds a traceback in scrollback and excludes nearby serial output and REPL prompts", () => {
    const lines = [header, frame, firstError];
    const terminal = buffer(["Starting board", ...lines, "Subsequent output", ">>> "], "", 4);
    assert.deepEqual(readRecentSerialTracebacks(terminal), [{traceback: lines.join("\n"), error: firstError, startRow: 3, endRow: 3}]);
});

test("returns nothing for ordinary output, a summary without a traceback, or an incomplete traceback", () => {
    assert.deepEqual(readRecentSerialTracebacks(buffer(["Ready", firstError, ">>> "])), []);
    assert.deepEqual(readRecentSerialTracebacks(buffer([header, "Starting board"])), []);
    assert.deepEqual(readRecentSerialTracebacks(buffer([header, frame], firstError)), []);
});

test("joins the header, frame, and summary across terminal wraps", () => {
    const terminal = buffer([
        "Traceback (most recent",
        [" call last):", true],
        '  File "code.py", ',
        ["line 11, in <module>", true],
        "ModuleNotFoundError: no module ",
        ["named 'missing'", true],
    ]);
    assert.deepEqual(readRecentSerialTracebacks(terminal), [{
        traceback: [header, frame, firstError].join("\n"), error: firstError, startRow: 4, endRow: 5,
    }]);
});

test("does not return the completed rows of a wrapped summary still under the cursor", () => {
    const terminal = buffer([header, frame, "ModuleNotFoundError: no module "], ["named 'missing'", true]);
    assert.deepEqual(readRecentSerialTracebacks(terminal), []);
});

test("keeps older complete tracebacks in order and accepts message-free and custom exceptions", () => {
    const earlier = [header, frame, firstError];
    const expected = [header, frame, "hardware.MissingDevice"];
    const terminal = buffer([...earlier, "Loading again", ...expected, header, frame], "Partial");
    assert.deepEqual(readRecentSerialTracebacks(terminal), [
        {traceback: earlier.join("\n"), error: firstError, startRow: 2, endRow: 2},
        {traceback: expected.join("\n"), error: "hardware.MissingDevice", startRow: 6, endRow: 6},
    ]);
    assert.deepEqual(readRecentSerialTracebacks(buffer([header, "KeyboardInterrupt"])), [{
        traceback: [header, "KeyboardInterrupt"].join("\n"), error: "KeyboardInterrupt", startRow: 1, endRow: 1,
    }]);
});

test("bounds the amount of serial history and the UTF-8 payload size", () => {
    const old = buffer([header, frame, firstError, ...Array(250).fill("Still running")]);
    const oversized = buffer([header, frame, "ValueError: " + "é".repeat(9000)]);
    assert.deepEqual(readRecentSerialTracebacks(old), []);
    assert.deepEqual(readRecentSerialTracebacks(oversized), []);
    const earlier = [header, frame, firstError];
    const withOversized = buffer([...earlier, header, frame, "ValueError: " + "é".repeat(9000)]);
    assert.deepEqual(readRecentSerialTracebacks(withOversized), [{
        traceback: earlier.join("\n"), error: firstError, startRow: 2, endRow: 2,
    }]);
});
