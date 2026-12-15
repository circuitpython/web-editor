import assert from "node:assert/strict";
import test from "node:test";
import {MessageChannel} from "node:worker_threads";
import {connectEmbeddedAiEditor, serveEmbeddedAiEditor} from "../../../js/common/embedded-ai-editor.js";

function connectBoard(t, source, applyResult) {
    const channel = new MessageChannel();
    const editor = connectEmbeddedAiEditor(channel.port1);
    const stop = serveEmbeddedAiEditor(channel.port2, {
        captureSource: () => ({source, snapshot: {source}}),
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
    const alpha = connectBoard(t, "print('Alpha')", () => assert.fail("Alpha should stay unchanged"));
    const bravo = connectBoard(t, "print('Bravo')", (snapshot, edit) => {
        calls.push({snapshot, edit});
        return "Updated Bravo";
    });
    const {signal} = new AbortController();
    const first = await alpha.capture(signal);
    const second = await bravo.capture(signal);
    const edit = {source: "print('Updated')", format: false, saveAs: null};

    await assert.rejects(bravo.apply(first.snapshot, edit, signal), /board editor changed/i);
    assert.equal(await bravo.apply(second.snapshot, edit, signal), "Updated Bravo");
    await assert.rejects(bravo.apply(second.snapshot, edit, signal), /board editor changed/i);
    assert.deepEqual(calls, [{snapshot: {source: second.source}, edit}]);
});

test("closing a connection cancels an edit in the previous board", async t => {
    const started = Promise.withResolvers();
    const canceled = Promise.withResolvers();
    const board = connectBoard(t, "print('Alpha')", async (_snapshot, _edit, signal) => {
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
