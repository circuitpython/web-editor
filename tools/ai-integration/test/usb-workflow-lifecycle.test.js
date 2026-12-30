import assert from "node:assert/strict";
import * as moduleHooks from "node:module";
import test from "node:test";
import {FileOps, REPL} from "@adafruit/circuitpython-repl-js";

// Vite adapts the browser-only FileSaver dependency. These tests never save a download.
function resolveBrowserDependency(specifier, context, nextResolve) {
    if (specifier === "file-saver") {
        return {
            url: "data:text/javascript,export function saveAs() {}",
            shortCircuit: true,
        };
    }
    return nextResolve(specifier, context);
}

let browserDependencyHook;
if (moduleHooks.registerHooks) {
    browserDependencyHook = moduleHooks.registerHooks({resolve: resolveBrowserDependency});
} else {
    moduleHooks.register(`data:text/javascript,${encodeURIComponent(`${resolveBrowserDependency}
export {resolveBrowserDependency as resolve};`)}`, import.meta.url);
}
const {USBWorkflow} = await import("../../../js/workflows/usb.js");
browserDependencyHook?.deregister();

async function createWorkflow(t) {
    t.mock.method(FileOps.prototype, "isReadOnly", async () => false);
    const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
    Object.defineProperty(globalThis, "document", {
        configurable: true,
        value: {getElementById: () => null},
    });
    t.after(() => {
        if (originalDocument) Object.defineProperty(globalThis, "document", originalDocument);
        else delete globalThis.document;
    });

    const workflow = new USBWorkflow();
    await workflow.init({debugLogFunc() {}, loadEditorFunc() {}});
    return workflow;
}

function serialPort() {
    const port = new EventTarget();
    const writes = [];
    const writer = {
        ready: Promise.resolve(),
        async write(bytes) {
            writes.push(new TextDecoder().decode(bytes));
        },
        releaseLock() {},
    };
    port.connected = false;
    port.open = async () => {
        port.connected = true;
        port.readable = new ReadableStream();
        port.writable = {getWriter: () => writer};
    };
    port.close = async () => {
        port.connected = false;
        port.readable = null;
        port.writable = null;
    };
    return {port, writer, writes};
}

test("disconnect restores CIRCUITPY only when the serial port is still available", async t => {
    const workflow = await createWorkflow(t);
    const enableUsbDrive = t.mock.method(REPL.prototype, "enableUsbDrive", async () => true);
    const disconnected = t.mock.method(workflow, "onDisconnected");

    const clean = serialPort();
    await workflow._switchToDevice(clean.port);
    const cleanRepl = workflow.repl;
    workflow._usbDriveDisabled = true;
    await workflow.disconnectButtonHandler();
    assert.equal(enableUsbDrive.mock.callCount(), 1);
    assert.equal(enableUsbDrive.mock.calls[0].this, cleanRepl);
    assert.equal(workflow._usbDriveDisabled, false);

    const lost = serialPort();
    await workflow._switchToDevice(lost.port);
    workflow._usbDriveDisabled = true;
    lost.port.connected = false;
    lost.port.dispatchEvent(new Event("disconnect"));
    assert.equal(disconnected.mock.callCount(), 2);
    await disconnected.mock.calls[1].result;

    assert.equal(enableUsbDrive.mock.callCount(), 1);
    assert.equal(workflow._usbDriveDisabled, false);
    assert.equal(workflow.connectionStatus(true), false);
});

test("a framing error can replace the reader and still allow a clean drive restore", async t => {
    const workflow = await createWorkflow(t);
    const {port} = serialPort();
    const open = port.open;
    let initialController;
    port.open = async () => {
        await open();
        port.readable = new ReadableStream({
            start(controller) { initialController = controller; },
        });
    };
    await workflow._switchToDevice(port);
    t.after(() => workflow.disconnectButtonHandler());
    workflow._usbDriveDisabled = true;
    const receive = t.mock.method(workflow.repl, "onSerialReceive", async () => {});
    const restoreDrive = t.mock.method(workflow.repl, "enableUsbDrive", async () => true);

    const original = port.readable;
    port.readable = new ReadableStream({
        start(controller) { controller.enqueue(new TextEncoder().encode(">>> ")); },
    });
    initialController.error(new DOMException("Serial framing error", "FramingError"));
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(original.locked, false);
    assert.equal(port.readable.locked, true);
    assert.equal(receive.mock.calls[0]?.arguments[0].data, ">>> ");
    assert.equal(workflow.connectionStatus(), true);
    assert.equal(restoreDrive.mock.callCount(), 0);

    await workflow.disconnectButtonHandler();
    assert.equal(restoreDrive.mock.callCount(), 1);
});

test("reconnect uses a fresh REPL and keeps stale writes off the new port", async t => {
    const workflow = await createWorkflow(t);
    const first = serialPort();
    await workflow._switchToDevice(first.port);
    const oldRepl = workflow.repl;

    let unblock;
    first.writer.ready = new Promise(resolve => { unblock = resolve; });
    t.after(unblock);
    const pendingWrite = Promise.resolve(oldRepl.serialTransmit("stale pending write")).catch(() => {});

    await workflow.disconnectButtonHandler();
    const second = serialPort();
    await workflow._switchToDevice(second.port);
    assert.notEqual(workflow.repl, oldRepl);

    const runCode = t.mock.method(REPL.prototype, "runCode", async () =>
        "CP_EDITOR_VERSION\t11.0.1-12-gabcdef on 2026-12-31\tAdafruit CLUE with nRF52840\tclue_nrf52840_express\t0123456789ABCDEF\r\n");
    const readFile = t.mock.method(FileOps.prototype, "readFile", async () => null);
    const info = await workflow.fileHelper.versionInfo();
    assert.deepEqual(info, {
        version: "11.0.1-12-gabcdef",
        build_date: "2026-12-31",
        board_name: "Adafruit CLUE",
        mcu_name: "nRF52840",
        board_id: "clue_nrf52840_express",
        uid: "0123456789ABCDEF",
    });
    assert.equal(readFile.mock.callCount(), 0);
    assert.equal(runCode.mock.calls[0].this, workflow.repl);

    unblock();
    await pendingWrite;
    await Promise.resolve(oldRepl.serialTransmit("stale callback")).catch(() => {});
    await workflow.repl.serialTransmit("current write");
    assert.deepEqual(first.writes, []);
    assert.deepEqual(second.writes, ["current write"]);

    await workflow.disconnectButtonHandler();
});

test("serial device info falls back to the boot file if live identity is unavailable", async t => {
    const workflow = await createWorkflow(t);
    const {port} = serialPort();
    await workflow._switchToDevice(port);
    t.after(() => workflow.disconnectButtonHandler());

    t.mock.method(REPL.prototype, "runCode", async () => "CP_EDITOR_VERSION\tpartial output");
    let bootInfo = "Adafruit CircuitPython 11.0.1 on 2026-12-31; Adafruit CLUE with nRF52840\n"
        + "Board ID:clue_nrf52840_express\n";
    const readFile = t.mock.method(FileOps.prototype, "readFile", async () => bootInfo);
    const info = await workflow.fileHelper.versionInfo();
    assert.equal(info.version, "11.0.1");
    assert.equal(info.board_id, "clue_nrf52840_express");
    assert.deepEqual(readFile.mock.calls[0].arguments, ["/boot_out.txt", false]);

    bootInfo = null;
    assert.equal(await workflow.fileHelper.versionInfo(), null);
});

test("a confirmed safe mode reboot does not send a soft restart afterward", async t => {
    const workflow = await createWorkflow(t);
    t.mock.method(workflow, "safeMode", async () => true);
    t.mock.method(workflow._okCancelDialog, "open", async () => "ok");
    const reboot = t.mock.method(workflow, "rebootDevice", async () => {});
    const softRestart = t.mock.method(workflow.repl, "softRestart", async () => {});

    await workflow.restartDevice();

    assert.equal(reboot.mock.callCount(), 1);
    assert.equal(softRestart.mock.callCount(), 0);
});
