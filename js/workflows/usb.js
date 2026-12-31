import {CONNTYPE, CONNSTATE} from '../constants.js';
import {Workflow} from './workflow.js';
import {GenericModal, DeviceInfoModal} from '../common/dialogs.js';
import {FileOps, REPL} from '@adafruit/circuitpython-repl-js';
import {FileTransferClient as ReplFileTransferClient} from '../common/repl-file-transfer.js';
import {FileTransferClient as FSAPIFileTransferClient} from '../common/fsapi-file-transfer.js';
import { isChromeOs, isLinux, isMicrosoftWindows } from '../common/utilities.js';

let btnRequestSerialDevice, btnSelectHostFolder, btnUseHostFolder, lblWorkingfolder;

class USBWorkflow extends Workflow {
    constructor() {
        super();
        this._serialDevice = null;
        this.titleMode = false;
        this.reader = null;
        this.writer = null;
        this.connectDialog = new GenericModal("usb-connect");
        this.infoDialog = new DeviceInfoModal("device-info");
        this._fileContents = null;
        this.type = CONNTYPE.Usb;
        this._partialToken = null;
        this._uid = null;
        this._readLoopPromise = null;
        this._messageCallback = null;
        this._serialDisconnectCallback = null;
        this._btnSelectHostFolderCallback = null;
        this._btnUseHostFolderCallback = null;
        this._usbDriveDisabled = false;
        this.buttonStates = [
            {request: false, select: false},
            {request: true, select: false},
            {request: false, select: true},
        ];
    }

    async init(params) {
        await super.init(params);
    }

    // This is called when a user clicks the main disconnect button
    async disconnectButtonHandler(e) {
        await super.disconnectButtonHandler(e);
        if (this._serialDevice || this.connectionStatus()) {
            await this.onDisconnected(null, false);
        }
    }

    async onConnected(e) {
        // super.onConnected sets _connected=CONNSTATE.connected and closes
        // the connect dialog. Run it first so that loadEditor() (and any
        // other code that gates on connectionStatus()) sees us as fully
        // connected.
        await super.onConnected(e);
        this.debugLog("connected");
        await this.loadEditor();
    }

    async onDisconnected(e, reconnect = true, deviceLost = false) {
        // Guard against the disconnect callbacks firing twice (e.g. the
        // "disconnect" event AND the read-loop catch both call us when a
        // device is unplugged — see issue #373).
        if (this._isDisconnecting) {
            return;
        }
        this._isDisconnecting = true;

        // Newer CircuitPython firmware lets the editor temporarily make the
        // filesystem writable over the REPL by taking the CIRCUITPY USB drive
        // offline. Put the drive back before closing the serial connection so
        // it is available to the host again after a clean disconnect.
        if (deviceLost) {
            // The firmware restores the default drive state on the next boot.
            this._usbDriveDisabled = false;
        } else {
            await this._restoreUsbDrive();
        }

        // If we got here because the underlying device was lost (NetworkError),
        // the writable stream is errored and any further writes will throw
        // unhandled NetworkErrors. Force reconnect=false so we don't loop
        // back through connect() on a gone device; the user can click Connect
        // (which now remembers the last backend — issue #373) to try again.
        let safeReconnect = reconnect && !deviceLost;

        if (this.reader) {
            try {
                await this.reader.cancel();
            } catch (error) {
                // Reader cancel can reject with NetworkError on a lost device
                console.warn("Error calling reader.cancel:", error);
                safeReconnect = false;
            }
            this.reader = null;
        }
        if (this.writer) {
            try {
                await this.writer.releaseLock();
            } catch (error) {
                console.warn("Error calling writer.releaseLock:", error);
                safeReconnect = false;
            }
            this.writer = null;
        }

        if (this._serialDevice) {
            this._serialDevice.removeEventListener("message", this._messageCallback);
            this._serialDevice.removeEventListener("disconnect", this._serialDisconnectCallback);
            try {
                await this._serialDevice.close();
            } catch (error) {
                console.warn("Error calling _serialDevice.close:", error);
                safeReconnect = false;
            }
            this._serialDevice = null;
        }

        try {
            await super.onDisconnected(e, safeReconnect);
        } finally {
            this._isDisconnecting = false;
        }
    }

    async serialTransmit(msg) {
        const writer = this.writer;
        if (!writer) {
            return;
        }
        const encMessage = new TextEncoder().encode(msg);

        // Any of these awaits can reject with NetworkError if the device was
        // unplugged or otherwise lost (#373). We treat any of those as a
        // disconnect event and stop touching the writer instead of letting the
        // unhandled rejection escape (which used to spam the console at
        // script.js:592).
        try {
            await writer.ready;
            if (this.writer !== writer) return;
            await writer.write(encMessage);
            if (this.writer !== writer) return;
            await writer.ready;
        } catch (err) {
            if (this.writer === writer) {
                console.warn("Serial transmit error, treating as disconnect:", err);
                await this.onDisconnected(null, false, true);
            }
        }
    }

    async connect() {
        let result;
        if (result = await super.connect() instanceof Error) {
            return result;
        }

        return await this.connectToDevice();
    }

    async connectToDevice() {
        return await this.connectToSerial();
    }

    async connectToSerial() {
        // There's no way to reference a specific port, so we just hope the user
        // only has a single device stored and connected. However, we can check that
        // the device on the stored port is currently connected by checking if the
        // readable and writable properties are null.

        // Can throw a Security Error if permissions are not granted
        let allDevices = await navigator.serial.getPorts();
        let connectedDevices = [];
        for (let device of allDevices) {
            let devInfo = await device.getInfo();
            if (devInfo.readable && devInfo.writable) {
                connectedDevices.push(device);
            }
        }
        let device = null;

        if (connectedDevices.length == 1) {
            device = connectedDevices[0];
            deviceInfo = await device.getInfo()
            console.log(`Got previously connected device: ${deviceInfo}`);
            try {
                // Attempt to connect to the saved device. If it's not found, this will fail.
                await this._switchToDevice(device);
            } catch (e) {
                // We should probably remove existing devices if it fails here
                await device.forget();

                console.log("Failed to automatically connect to saved device. Prompting user to select a device.");
                // If the user doesn't select a port, an exception is thrown
                device = await navigator.serial.requestPort();
            }
        } else {
            console.log('No previously connected device. Prompting user to select a device.');
            // If the user doesn't select a port, an exception is thrown
            device = await navigator.serial.requestPort();
        }
        console.log(`Selected device: ${device}`);


        // If we didn't automatically use a saved device
        if (!this._serialDevice) {
            console.log('> Requested ', device);
            await this._switchToDevice(device);
        }

        if (this._serialDevice != null) {
            console.log(`Current serial device is: ${this._serialDevice}. Proceeding to step 2.`);
            this.connectionStep(2);
            return true;
        }
        console.log("Couldn't connect to serial port");
        return false;
    }

    async showConnect(documentState) {
        let p = this.connectDialog.open();
        let modal = this.connectDialog.getModal();
        this._wireBackToChooser(modal);
        btnRequestSerialDevice = modal.querySelector('#requestSerialDevice');
        btnSelectHostFolder = modal.querySelector('#selectHostFolder');
        btnUseHostFolder = modal.querySelector('#useHostFolder');
        lblWorkingfolder = modal.querySelector('#workingFolder');

        // Map the button states to the buttons
        this.connectButtons = {
            request: btnRequestSerialDevice,
            select: btnSelectHostFolder,
        };

        btnRequestSerialDevice.disabled = true;
        btnSelectHostFolder.disabled = true;
        this.clearConnectStatus();
        let serialConnect = async (event) => {
            try {
                this.clearConnectStatus();
                await this.connectToSerial();
            } catch (e) {
                console.log('connectToSerial() returned error: ', e);
                this.showConnectStatus(this._suggestSerialConnectActions(e));
            }
        };
        btnRequestSerialDevice.removeEventListener('click', serialConnect);
        btnRequestSerialDevice.addEventListener('click', serialConnect);

        btnSelectHostFolder.removeEventListener('click', this._btnSelectHostFolderCallback)
        this._btnSelectHostFolderCallback = async (event) => {
            try {
                this.clearConnectStatus();
                await this._selectHostFolder();
            } catch (e) {
                this.showConnectStatus(this._suggestFileConnectActions(e));
        }
        };
        btnSelectHostFolder.addEventListener('click', this._btnSelectHostFolderCallback);


        btnUseHostFolder.removeEventListener('click', this._btnUseHostFolderCallback);
        this._btnUseHostFolderCallback = async (event) => {
            await this._useHostFolder();
        }
        btnUseHostFolder.addEventListener('click', this._btnUseHostFolderCallback);

        // Check if WebSerial is available
        if (!(await this.available() instanceof Error)) {
            // If so, hide the WebSerial Unavailable Message
            let stepOne;
            if (stepOne = modal.querySelector('.step:first-of-type')) {
                stepOne.classList.add("hidden");
            }
            this.connectionStep(1);
        } else {
            // If not, hide all steps beyond the message
            modal.querySelectorAll('.step:not(:first-of-type)').forEach((stepItem) => {
                stepItem.classList.add("hidden");
            });
            this.connectionStep(0);
        }

        // Hide the last step until we determine that we need it
        let lastStep;
        if (lastStep = modal.querySelector('.step:last-of-type')) {
            lastStep.classList.add("hidden");
        }

        // TODO: If this is closed before all steps are completed (when using FSAPI), we should close the
        // serial connection probably by calling onDisconnect()

        return await p;
    }

    async available() {
        if (!('serial' in navigator)) {
            return Error("Web Serial is not enabled in this browser");
        }
        return true;
    }

    // FSAPI specific functions
    async _selectHostFolder() {
        console.log('Initializing File Transfer Client...');
        const fileClient = this.fileHelper.getFileClient();
        const changed = await fileClient.loadDirHandle(false);
        if (changed) {
            await this._hostFolderChanged();
        }
    }

    async _useHostFolder() {
        await this.fileHelper.listDir('/');
        this.onConnected();
    }

    async _hostFolderChanged() {
        const fileClient = this.fileHelper.getFileClient();
        const folderName = fileClient.getWorkingDirectoryName();
        console.log("New folder name:", folderName);
        if (folderName) {
            // Set the working folder label
            if (isMicrosoftWindows() || isChromeOs()) {
                lblWorkingfolder.innerHTML = "OK";
            } else {
                lblWorkingfolder.textContent = `Use ${folderName}`;
            }
            btnUseHostFolder.classList.remove("hidden");
            btnSelectHostFolder.innerHTML = "Select Different Folder";
            btnSelectHostFolder.classList.add("inverted");
            btnSelectHostFolder.classList.remove("first-item");
        }
    }

    async _trySerialFileTransfer(repl) {
        try {
            return await this.showBusy(repl.tryDisableUsbDrive());
        } catch (error) {
            console.warn("Unable to disable the CIRCUITPY USB drive:", error);
        }
        return false;
    }

    async _restoreUsbDrive() {
        if (!this._usbDriveDisabled) {
            return;
        }

        try {
            if (await this.repl.enableUsbDrive()) {
                console.log("CIRCUITPY USB drive restored");
            } else {
                console.warn("CircuitPython could not restore the CIRCUITPY USB drive");
            }
        } catch (error) {
            // A physical disconnect makes the REPL unavailable before this
            // cleanup can run. The next hard reset restores the firmware's
            // default USB drive setting.
            console.warn("Unable to restore the CIRCUITPY USB drive:", error);
        } finally {
            this._usbDriveDisabled = false;
        }
    }

    // Workflow specific Functions
    async _switchToDevice(device) {
        await device.open({baudRate: 115200});
        this._serialDevice = device;
        // A reset can leave the old raw REPL waiting for a response. Its
        // buffers and outstanding commands belong to the old USB connection.
        const repl = new REPL();
        this._bindRepl(repl);
        const isCurrent = () => this.repl === repl && this._serialDevice === device && !this._isDisconnecting;
        this._messageCallback = event => {
            if (this.repl === repl) return repl.onSerialReceive(event);
        };
        device.addEventListener("message", this._messageCallback);

        this._serialDisconnectCallback = async e => {
            if (this.repl !== repl || this._serialDevice !== device) return;
            try {
                await this.onDisconnected(e, false, true);
            } catch (error) {
                console.warn("Error closing the lost serial device:", error);
            }
        };
        device.addEventListener("disconnect", this._serialDisconnectCallback);

        console.log("Starting Read Loop");
        // The read loop handles recoverable errors. Once the stream is gone,
        // leave reconnecting to the user instead of reopening a lost device (#373).
        this._readLoopPromise = this._readSerialLoop(device, repl).catch(async error => {
            if (isCurrent()) {
                console.warn("Read loop ended with error:", error);
                await this.onDisconnected(null, false, true);
            }
        });

        if (device.writable) {
            this.writer = device.writable.getWriter();
            await this.writer.ready;
        }
        if (!isCurrent()) return;

        // Mark as partially connected: serial is open but the file client is not yet
        // initialized. We must not advertise CONNSTATE.connected here because callers
        // (e.g., save handlers) check connectionStatus() and will dereference fileHelper
        // before initFileClient() has run. See issue #327.
        this.updateConnected(CONNSTATE.partial);

        // At this point we should see if we should init the file client and check if have a saved dir handle
        const fileops = new FileOps(repl, false);
        const readOnly = await this.showBusy(fileops.isReadOnly());
        if (!isCurrent()) return;
        if (readOnly) {
            const useSerial = await this._trySerialFileTransfer(repl);
            if (!isCurrent()) return;
            if (useSerial) {
                this._usbDriveDisabled = true;
                console.log("CIRCUITPY USB drive disabled; using serial file transfer");
                this.initFileClient(new ReplFileTransferClient(this.connectionStatus.bind(this), repl));
                this.onConnected();
                return;
            }

            // UID Only needed for matching the CIRCUITPY drive with the Serial Terminal
            await this.showBusy(this._getDeviceUid());
            if (!isCurrent()) return;
            let modal = this.connectDialog.getModal();

            // Show the last step
            let lastStep;
            if (lastStep = modal.querySelector('.step:last-of-type')) {
                lastStep.classList.remove("hidden");
            }

            // File System is read only, so we'll assume there is a CIRCUITPY drive mounted
            this.initFileClient(new FSAPIFileTransferClient(this.connectionStatus.bind(this), this._uid));
            const fileClient = this.fileHelper.getFileClient();
            const result = await fileClient.loadSavedDirHandle();
            if (!isCurrent()) return;
            if (result) {
                console.log("Successfully loaded directory:", fileClient.getWorkingDirectoryName());
                await this._hostFolderChanged();
            } else {
                console.log("Failed to load directory");
            }
            // Note: in the read-only path we remain at CONNSTATE.partial until the user
            // confirms a working host folder via _useHostFolder(), which calls onConnected().
            // This ensures save/open attempts triggered before folder selection re-open
            // the connect dialog instead of dereferencing a half-initialized fileHelper.
        } else {
            // File System is writable, so we can use the REPL File Transfer Client
            this.initFileClient(new ReplFileTransferClient(this.connectionStatus.bind(this), repl));
            //await this.fileHelper.listDir('/');
            this.onConnected();
        }
    }

    async _getDeviceUid() {
        // TODO: Make this python code more robust for older devices
        // For instance what if there is an import error with binascii
        // or uid is not set due to older firmware
        // or microcontroller is a list
        // It might be better to take a minimal python approach and do most of
        // the conversion in the javascript code

        console.log("Getting Device UID...");
        let result = await this.repl.runCode(
`import microcontroller
import binascii
print(binascii.hexlify(microcontroller.cpu.uid).decode('ascii').upper())`
        );
        // Strip out whitespace as well as start and end quotes
        if (result) {
            this._uid = result.trim().slice(1, -1);
            console.log("Device UID: " + this._uid);
            this.debugLog("Device UID: " + this._uid)
        } else {
            console.log("Failed to get Device UID, result was", result);
        }
    }

    async _readSerialLoop(device, repl) {
        const messageEvent = new Event("message");
        const decoder = new TextDecoder();

        while (device.readable && this._serialDevice === device && this.repl === repl) {
            const stream = device.readable;
            const reader = stream.getReader();
            this.reader = reader;
            try {
                while (this.reader === reader) {
                    const {value, done} = await reader.read();
                    if (done || this.reader !== reader) return;
                    if (value) {
                        messageEvent.data = decoder.decode(value);
                        device.dispatchEvent(messageEvent);
                    }
                }
                return;
            } catch (error) {
                // Web Serial replaces readable after a framing, parity, or
                // buffer error. Unplugging the device leaves no stream to read.
                if (!device.readable || device.readable === stream) throw error;
                console.warn("Serial read error, resuming on the new stream:", error);
            } finally {
                reader.releaseLock();
                if (this.reader === reader) this.reader = null;
            }
        }
    }

    // Analyzes the error returned from the WebSerial API and returns human readable feedback.
    _suggestSerialConnectActions(error) {
        if (error.name == "NetworkError" && error.message.includes("Failed to open serial port")) {
            return "The serial port could not be opened. Make sure the correct port is selected and no other program is using it. For more information, see the JavaScript console.";
        } else if (error.name == "NotFoundError") {
            const retryMessage = "No serial port was selected. Press the 'Connect to Device' button to try again.";
            if (isLinux() && navigator.userAgent.includes("Firefox/")) {
                return retryMessage + " If the picker was empty and Firefox was installed as a Snap, try " +
                    `<a href="https://support.mozilla.org/en-US/kb/install-firefox-linux#w_local-firefox-installation-in-users-account" target="_blank" rel="noopener noreferrer">installing Firefox from Mozilla's Linux download</a>.`;
            }
            return retryMessage;
        } else if (error.name == "SecurityError") {
            return "Permissions to access the serial port were not granted. Please check your browser settings and try again.";
        }
        return `Connect to Serial Port returned error: ${error}`;
    }

    // Analyzes the error from the FSAPI and returns human readable feedback
    _suggestFileConnectActions(error) {
        if (error.name == "SecurityError") {
            return "Permissions to access the filesystem were not granted. Please check your browser settings and try again.";
        } else if (error.name == "AbortError") {
            return "No folder selected. Press the 'Select New Folder' button to try again.";
        } else if (error.name == "TypeError")
        return `Connect to Filesystem returned error: ${error}`;

    }

    async showInfo(documentState) {
        return await this.infoDialog.open(this, documentState);
    }
}

export {USBWorkflow};
