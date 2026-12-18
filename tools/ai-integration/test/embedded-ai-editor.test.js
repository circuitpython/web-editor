import assert from "node:assert/strict";
import test from "node:test";
import {once} from "node:events";
import {MessageChannel} from "node:worker_threads";
import {connectEmbeddedAiEditor, serveEmbeddedAiEditor} from "../../../js/common/embedded-ai-editor.js";

const captureText = source => () => ({source, snapshot: {source}});

function connectBoard(t, captureSource, applyResult) {
    const channel = new MessageChannel();
    const editor = connectEmbeddedAiEditor(channel.port1);
    const stop = serveEmbeddedAiEditor(channel.port2, {
        captureSource,
        applyResult,
    });
    t.after(() => {
        editor.close();
        stop();
    });
    return editor;
}

test("an AI edit can use its own board snapshot once", async t => {
    const calls = [];
    const alpha = connectBoard(t, captureText("print('Alpha')"), () => assert.fail("Alpha should stay unchanged"));
    const bravo = connectBoard(t, captureText("print('Bravo')"), (snapshot, edit) => {
        calls.push({snapshot, edit});
        return {message: "Updated Bravo", changed: true};
    });
    const {signal} = new AbortController();
    const first = await alpha.capture(signal);
    const second = await bravo.capture(signal);
    const edit = {source: "print('Updated')", format: false, saveAs: null};

    await assert.rejects(bravo.apply(first.snapshot, edit, signal), /board editor changed/i);
    assert.deepEqual(await bravo.apply(second.snapshot, edit, signal), {message: "Updated Bravo", changed: true});
    await assert.rejects(bravo.apply(second.snapshot, edit, signal), /board editor changed/i);
    assert.deepEqual(calls, [{snapshot: {source: second.source}, edit}]);
});

test("a legacy hosted editor still receives a plain status message", async t => {
    const {port1, port2} = new MessageChannel();
    const stop = serveEmbeddedAiEditor(port2, {
        captureSource: captureText("print('Alpha')"),
        applyResult: () => ({message: "Updated Alpha", changed: true}),
    });
    t.after(() => {
        port1.close();
        stop();
    });

    port1.postMessage({id: "capture", type: "capture"});
    const [{value: {snapshot}}] = await once(port1, "message");
    port1.postMessage({id: "apply", type: "apply", snapshot, edit: {source: "print('Updated')"}});
    const [response] = await once(port1, "message");
    assert.deepEqual(response, {id: "apply", value: "Updated Alpha"});
});

test("closing a connection cancels an edit in the previous board", async t => {
    const started = Promise.withResolvers();
    const canceled = Promise.withResolvers();
    const board = connectBoard(t, captureText("print('Alpha')"), async (_snapshot, _edit, signal) => {
        signal.addEventListener("abort", canceled.resolve, {once: true});
        started.resolve();
        await canceled.promise;
    });
    const {signal} = new AbortController();
    const {snapshot} = await board.capture(signal);
    const result = board.apply(snapshot, {source: "print('Updated')"}, signal);
    await started.promise;
    board.close();
    await assert.rejects(result, /board editor has closed/i);
    await canceled.promise;
});

test("open Python tabs opt in to a workspace and keep the tab snapshot in the board editor", async t => {
    const files = [
        {id: "1", path: "/code.py", source: "import sensors"},
        {id: "2", path: "/sensors.py", source: "ready = False"},
    ];
    const boardSnapshot = {files, board: () => {}};
    const edits = [
        {id: "2", source: "ready = True"},
        {id: "1", source: "import sensors\nprint(sensors.ready)"},
    ];
    const receivedScopes = [];
    const calls = [];
    const scopeAwareBoard = connectBoard(t, includeOpenTabs => {
        receivedScopes.push(includeOpenTabs);
        return includeOpenTabs ? {files, snapshot: boardSnapshot} : captureText(files[0].source)();
    }, (snapshot, edit) => {
        calls.push({snapshot, edit});
        return "Updated two tabs";
    });
    const {signal} = new AbortController();

    const active = await scopeAwareBoard.capture(signal);
    const workspace = await scopeAwareBoard.capture(signal, true);
    assert.deepEqual(active, {source: files[0].source, snapshot: active.snapshot});
    assert.deepEqual(workspace, {files, snapshot: workspace.snapshot});
    assert.equal(typeof workspace.snapshot, "string");
    assert.deepEqual(receivedScopes, [false, true]);
    assert.equal(await scopeAwareBoard.apply(workspace.snapshot, {edits}, signal), "Updated two tabs");
    assert.equal(calls[0].snapshot, boardSnapshot);
    assert.deepEqual(calls[0].edit, {edits});
});

test("the board editor rejects workspace edits outside the captured tabs", async t => {
    const files = [{id: "1", path: "/code.py", source: "print('Alpha')"}];
    const board = connectBoard(t, () => ({files, snapshot: {files}}), () => {
        assert.fail("An unknown tab must not reach the editor");
    });
    const {signal} = new AbortController();
    const {snapshot} = await board.capture(signal, true);
    await assert.rejects(board.apply(snapshot, {edits: [{id: "2", source: "print('Bravo')"}]}, signal));
});


test("the hosted panel receives only valid geometry from its board session", async t => {
    const {port1, port2} = new MessageChannel();
    const positions = [];
    const closed = Promise.withResolvers();
    const editor = connectEmbeddedAiEditor(port1, {onPanelBounds: bounds => positions.push(bounds)});
    const stop = serveEmbeddedAiEditor(port2, {
        captureSource: captureText("print('Hello')"),
        applyResult: () => assert.fail("Reporting panel geometry must not start an edit"),
    }, {onClose: closed.resolve});
    t.after(() => {
        editor.close();
        stop();
    });

    const bounds = {left: 0, top: 240, width: 400, height: 180};
    port2.postMessage({type: "panel-bounds", bounds: {...bounds, extra: "ignored"}});
    port2.postMessage({type: "panel-bounds", bounds: {...bounds, width: Infinity}});
    port2.postMessage({type: "panel-bounds", bounds: {...bounds, height: 0}});
    port2.postMessage({type: "panel-bounds", bounds: null});
    await editor.capture(new AbortController().signal);
    assert.deepEqual(positions, [bounds, null]);
    editor.close();
    await closed.promise;
});


test("the board bridge accepts only bounded tracebacks for the explanation popup", async t => {
    const {port1, port2} = new MessageChannel();
    const explanations = [];
    const editor = connectEmbeddedAiEditor(port1, {onTracebackExplain: text => explanations.push(text)});
    const stop = serveEmbeddedAiEditor(port2, {
        captureSource: captureText("print('snapshot test')"),
        applyResult: () => assert.fail("Opening a traceback explanation must not apply an edit"),
    });
    t.after(() => {
        editor.close();
        stop();
    });

    const traceback = "Traceback (most recent call last):\n  File \"code.py\", line 1, in <module>\nImportError: no module named sensors";
    port2.postMessage({type: "traceback-explain", traceback});
    port2.postMessage({type: "traceback-explain", traceback: " \n"});
    port2.postMessage({type: "traceback-explain", traceback: "x".repeat(16 * 1024 + 1)});
    port2.postMessage({type: "traceback-explain", traceback: {text: traceback}});
    await editor.capture(new AbortController().signal);
    assert.deepEqual(explanations, [traceback]);
});


test("hosted content can grow or shrink the default board panel height within a safe range", async t => {
    const {port1, port2} = new MessageChannel();
    const heights = [];
    const editor = connectEmbeddedAiEditor(port1);
    const stop = serveEmbeddedAiEditor(port2, {
        captureSource: captureText("print('Hello')"),
        applyResult: () => assert.fail("Sizing the panel must not start an edit"),
    }, {onPanelHeight: height => heights.push(height)});
    t.after(() => {
        editor.close();
        stop();
    });

    editor.setPanelHeight(219.3);
    editor.setPanelHeight(219.9);
    editor.setPanelHeight(110);
    editor.setPanelHeight(10000);
    editor.setPanelHeight(0);
    editor.setPanelHeight(Infinity);
    for (const height of ["120", -1, 3.5, Infinity, 10000]) {
        port1.postMessage({type: "panel-height", height});
    }

    await editor.capture(new AbortController().signal);
    assert.deepEqual(heights, [220, 110, 4096]);
});
