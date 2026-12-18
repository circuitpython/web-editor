import assert from "node:assert/strict";
import test from "node:test";
import {createAiEditHistory} from "../../../js/common/ai-edit-history.js";

test("history moves a whole edit at once and drops the abandoned redo branch", () => {
    const history = createAiEditHistory();
    const changes = ["code.py", "helper.py"];
    const first = history.record(changes, "Updated both tabs.");
    const second = history.record(["code.py"], "Updated the active tab.");
    assert.equal(history.move("undo", batch => assert.deepEqual(batch, ["code.py"])).history.position, 1);
    assert.equal(history.move("undo", batch => assert.equal(batch, changes)).history.position, 0);
    assert.equal(history.move("redo", batch => assert.equal(batch, changes)).history.position, 1);
    const third = history.record(["helper.py"], "Updated helper.py.");
    assert.notEqual(third, second);
    assert.deepEqual(history.snapshot(), {entries: [
        {id: first, message: "Updated both tabs."},
        {id: third, message: "Updated helper.py."},
    ], position: 2});
    history.move("redo", () => assert.fail("There is no remaining redo entry"));
});

test("a blocked undo preserves the cursor and clearing the session drops its history", () => {
    const history = createAiEditHistory();
    history.record(["code.py"], "Updated code.py.");
    const initial = history.snapshot();
    assert.throws(() => history.move("undo", () => { throw new Error("Tab changed"); }), /Tab changed/);
    assert.deepEqual(history.snapshot(), initial);
    history.clear();
    assert.deepEqual(history.snapshot(), {entries: [], position: 0});
});
