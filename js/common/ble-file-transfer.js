import {FileTransferClient as BLEFileTransferClient} from '@adafruit/ble-file-transfer-js';
//import {FileTransferClient as BLEFileTransferClient} from '../../../ble-file-transfer-js/adafruit-ble-file-transfer.js';

const RESPONSE_TIMEOUT_MS = 10000;

class BLEFileTransferTimeoutError extends Error {
    constructor() {
        super("The Bluetooth device did not respond. Reconnect and try again.");
        this.name = "BLEFileTransferTimeoutError";
    }
}

// Wrapper that holds mutating-op promises open across the firmware
// autoreload + silent reconnect, so callers see a live GATT on return.
// See circuitpython/web-editor#377.
class FileTransferClient extends BLEFileTransferClient {
    constructor(bleDevice, bufferSize, workflow = null) {
        super(bleDevice, bufferSize);
        this._workflow = workflow;
        this.fileChangeAttempts = 0;
        this._fileRequestInProgress = false;
        this._pendingFileResponse = null;
        this._responseTimeoutError = null;
    }

    async checkConnection() {
        // A timed-out client must not accept packets from a new GATT session.
        // A manual reconnect creates a fresh FileTransferClient.
        if (this._responseTimeoutError) {
            throw this._responseTimeoutError;
        }
        return await super.checkConnection();
    }

    _pendingResponse() {
        const result = super._pendingResponse();
        const response = {timer: null, writes: 0};
        this._pendingFileResponse = response;
        const finish = settle => value => {
            clearTimeout(response.timer);
            this._pendingFileResponse = null;
            settle(value);
        };
        this._resolve = finish(this._resolve);
        this._reject = finish(this._reject);
        return result;
    }

    async _writeRequest(...parts) {
        const response = this._pendingFileResponse;
        if (response) {
            clearTimeout(response.timer);
            response.writes++;
            // Each file operation uses 0xN1 for its response, including
            // replies to READ_PACING (0x12) and WRITE_DATA (0x22).
            response.expectedCommand = (new DataView(parts[0]).getUint8(0) & 0xf0) | 1;
        }
        try {
            return await super._writeRequest(...parts);
        } finally {
            if (response) {
                response.writes--;
                this._waitForResponse(response);
            }
        }
    }

    async onTransferNotify(event) {
        if (event.target !== this._transfer || !event.target.value?.byteLength) {
            return;
        }
        const response = this._pendingFileResponse;
        if (response && this._offset === 0 && event.target.value.getUint8(0) !== response.expectedCommand) {
            return;
        }
        this._waitForResponse(response);
        await super.onTransferNotify(event);
    }

    _waitForResponse(response) {
        // Large writes can spend a long time sending a chunk. Count only the
        // idle time waiting for a reply, and restart on each notification.
        if (!response || response !== this._pendingFileResponse || response.writes) {
            return;
        }
        clearTimeout(response.timer);
        response.timer = setTimeout(() => {
            this._handleResponseTimeout(response).catch(error =>
                console.error("Could not close timed-out Bluetooth file transfer:", error));
        }, RESPONSE_TIMEOUT_MS);
    }

    async _handleResponseTimeout(response) {
        if (response !== this._pendingFileResponse) {
            return;
        }
        this._responseTimeoutError = new BLEFileTransferTimeoutError();
        const reject = this._reject;
        this._resolve = null;
        this._reject = null;
        // The protocol has no request IDs. Reset both ends of the connection
        // so a late reply cannot be mistaken for the result of the next request.
        const reset = this.onDisconnected();
        reject(this._responseTimeoutError);
        if (this._workflow) {
            await this._workflow.disconnectAfterFileTransferTimeout(this);
        } else {
            this._device.gatt?.disconnect();
        }
        await reset;
    }

    async onDisconnected() {
        this._transfer?.removeEventListener("characteristicvaluechanged", this._onTransferNotify);
        this._incomingFile = null;
        this._incomingOffset = 0;
        this._outgoingContents = null;
        this._outgoingOffset = 0;
        return await super.onDisconnected();
    }

    _signalMutatingOp() {
        // Even a failed operation may have changed the board's files.
        this.fileChangeAttempts++;
        if (this._workflow && typeof this._workflow.markMutatingOp === 'function') {
            this._workflow.markMutatingOp();
        }
    }

    async _awaitReconnectIfNeeded() {
        if (this._workflow && typeof this._workflow.awaitPostOpReconnect === 'function') {
            await this._workflow.awaitPostOpReconnect();
        }
    }

    async _fileRequest(operation, mutating = false) {
        // Reserve the shared response and payload state before the first
        // await. A second operation can otherwise change the first's buffers.
        if (this._fileRequestInProgress) {
            throw new Error("A Bluetooth file request is already in progress.");
        }
        this._fileRequestInProgress = true;
        let result;
        try {
            if (mutating) {
                this._signalMutatingOp();
            }
            result = await operation();
        } catch (error) {
            // The BLE library rejects with a string for STATUS_ERROR_READONLY.
            if (mutating && error === "Filesystem is read-only") {
                const writeProtectedError = new Error(error);
                writeProtectedError.writeProtected = true;
                throw writeProtectedError;
            }
            throw error;
        } finally {
            this._fileRequestInProgress = false;
        }
        if (mutating) {
            await this._awaitReconnectIfNeeded();
        }
        return result;
    }

    readFile(filename, raw) {
        return this._fileRequest(() => super.readFile(filename, raw));
    }

    listDir(path) {
        return this._fileRequest(() => super.listDir(path));
    }

    writeFile(path, offset, contents, modificationTime, raw) {
        return this._fileRequest(() => super.writeFile(path, offset, contents, modificationTime, raw), true);
    }

    move(oldPath, newPath) {
        return this._fileRequest(() => super.move(oldPath, newPath), true);
    }

    delete(path) {
        return this._fileRequest(() => super.delete(path), true);
    }

    makeDir(path, modificationTime) {
        return this._fileRequest(() => super.makeDir(path, modificationTime), true);
    }

    async readOnly() {
        // The BLE protocol reports read-only status on a file operation.
        // Keep writes available so users can save once they release the drive.
        return false;
    }

    async versionInfo() {
        // Possibly open /boot_out.txt and read the version info
        let versionInfo = {};
        console.log("Reading version info");
        let bootout = await this.readFile('/boot_out.txt', false);
        console.log(bootout);
        if (!bootout) {
            console.error("Unable to read boot_out.txt");
            return null;
        }
        bootout += "\n";

        // Add these items as they are found
        const searchItems = {
            version: /Adafruit CircuitPython (.*?) on/,
            build_date: /on ([0-9]{4}-[0-9]{2}-[0-9]{2});/,
            board_name: /; (.*?) with/,
            mcu_name: /with (.*?)\r?\n/,
            board_id: /Board ID:(.*?)\r?\n/,
            uid: /UID:([0-9A-F]{12,16})\r?\n/,
        }

        for (const [key, regex] of Object.entries(searchItems)) {
            const match = bootout.match(regex);

            if (match) {
                versionInfo[key] = match[1];
            }
        }

        return versionInfo;
    }
}

export {BLEFileTransferTimeoutError, FileTransferClient};
