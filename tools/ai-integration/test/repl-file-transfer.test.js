import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import test from "node:test";
import {FileTransferClient} from "../../../js/common/repl-file-transfer.js";

test("live Device Info works with CircuitPython 10.x uname values", async t => {
    const firmware = `
import os
import sys
from types import SimpleNamespace

sys.implementation.name = "circuitpython"
sys.modules["board"] = SimpleNamespace(board_id="clue_nrf52840_express")
sys.modules["microcontroller"] = SimpleNamespace(cpu=SimpleNamespace(uid=b"\\x01\\x23\\x45\\x67\\x89\\xab\\xcd\\xef"))
os.uname = lambda: SimpleNamespace(
    sysname="nRF52840", version="10.3.2 on 2026-08-04",
    machine="Adafruit CLUE nRF52840 Express with nRF52840",
)
`;
    let execution;
    const client = new FileTransferClient(() => true, {
        async runCode(code) {
            execution = spawnSync("python3", ["-I", "-"], {
                input: firmware + code,
                encoding: "utf8",
            });
            return execution.stdout;
        },
    });
    const readFile = t.mock.method(client, "readFile", async () => "");

    const info = await client.versionInfo();
    if (execution.error?.code === "ENOENT") {
        t.skip("Python 3 is needed to execute the REPL probe");
        return;
    }
    assert.ifError(execution.error);
    assert.equal(execution.status, 0, execution.stderr);
    assert.deepEqual(info, {
        version: "10.3.2",
        build_date: "2026-08-04",
        board_name: "Adafruit CLUE nRF52840 Express",
        mcu_name: "nRF52840",
        board_id: "clue_nrf52840_express",
        uid: "0123456789ABCDEF",
    });
    assert.equal(readFile.mock.callCount(), 0);
});
