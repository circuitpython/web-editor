import {sleep, isIp, switchDevice} from './utilities.js';
import {BLEFileTransferTimeoutError} from './ble-file-transfer.js';
import {renderFirmwareSuggestions} from './firmware-check.js';
import * as focusTrap from 'focus-trap';

const SELECTOR_CLOSE_BUTTON = ".popup-modal__close";
const SELECTOR_BLACKOUT = "#blackout";
const SELECTOR_CLICKBLOCK = "#clickblock";
const BLACKOUT_ZINDEX = 1000;

const modalLayers = [];
let scrollBeforeModal = 0;
let overflowBeforeModal = '';

function closeSingleModal() {
    if (modalLayers.length === 1) {
        modalLayers[0].owner.close();
    }
}

function closeTopModal() {
    const top = modalLayers.at(-1);
    if (modalLayers.length > 1 && top.modal.classList.contains('closable')) {
        top.owner.close();
    }
}

function updateModalLayers() {
    for (const [index, {modal}] of modalLayers.entries()) {
        modal.style.zIndex = BLACKOUT_ZINDEX + 3 + index * 2;
    }
    // Cover the lower dialogs so an outside click can dismiss only the top one.
    const clickBlock = document.querySelector(SELECTOR_CLICKBLOCK);
    if (clickBlock) {
        clickBlock.classList.toggle('is-blacked-out', modalLayers.length > 1);
        if (modalLayers.length > 1) {
            clickBlock.style.zIndex = Number(modalLayers.at(-1).modal.style.zIndex) - 1;
        }
    }
}

class GenericModal {
    constructor(modalId) {
        this._modalId = modalId;
        this._currentModal = null;
        this._resolve = null;
        this._reject = null;
        this.closeModal = this._closeModal.bind(this);
        this._elements = {};
        this._trap = null;
    }

    _addDialogElement(elementId, domElement, eventName = null, eventHandler = null) {
        if (elementId in this._elements) {
            this._removeDialogElement(elementId);
        }
        if (domElement) {
            let newElement = {
                element: domElement,
                event: eventName,
                handler: eventHandler ? eventHandler.bind(this) : null
            };
            if (newElement.handler && newElement.event) {
                newElement.element.addEventListener(newElement.event, newElement.handler);
            }
            this._elements[elementId] = newElement;
        }
    }

    _removeDialogElement(elementId) {
        if (!(elementId in this._elements)) {
            return false;
        }
        if (this._elements[elementId].handler && this._elements[elementId].event) {
            this._elements[elementId].element.removeEventListener(this._elements[elementId].event, this._elements[elementId].handler);
        }
        delete this._elements[elementId];
        return true;
    }

    _removeAllDialogElements() {
        let elementIdsToRemove = Object.keys(this._elements);
        for (const elementId of elementIdsToRemove) {
            this._removeDialogElement(elementId);
        }
    }

    _getElement(elementId) {
        if (elementId in this._elements) {
            return this._elements[elementId].element;
        }
        return null;
    }

    _setElementEnabled(elementId, enabled) {
        let element = this._getElement(elementId);
        if (!element) return;
        element.disabled = !enabled;
    }

    _setElementValue(elementId, value) {
        let element = this._getElement(elementId);
        if (!element) return;
        element.value = value;
    }

    _setElementHtml(elementId, value) {
        let element = this._getElement(elementId);
        if (!element) return;
        element.innerHTML = value;
    }

    async _showMessage(message, options) {
        const messageDialog = new MessageModal("message");
        return await messageDialog.open(message, options);
    }

    _addModalLayer(modal) {
        if (!modalLayers.length) {
            scrollBeforeModal = window.scrollY;
            overflowBeforeModal = document.body.style.overflow;
            const bodyBlackout = document.querySelector(SELECTOR_BLACKOUT);
            if (bodyBlackout) {
                bodyBlackout.classList.add('is-blacked-out');
                bodyBlackout.style.zIndex = BLACKOUT_ZINDEX;
                bodyBlackout.style.top = `${scrollBeforeModal}px`;
                bodyBlackout.addEventListener('click', closeSingleModal);
            }
            document.querySelector(SELECTOR_CLICKBLOCK)?.addEventListener('click', closeTopModal);
            document.body.style.overflow = 'hidden';
        }

        if (!this._trap && modal.dataset.tabbable !== "false"){
            this._trap = focusTrap.createFocusTrap(modal, {
                initialFocus: () => modal,
                allowOutsideClick: true,
            });
        }

        modalLayers.push({owner: this, modal});
        updateModalLayers();
        document.body.appendChild(modal);
    }

    _removeModalLayer() {
        const index = modalLayers.findIndex(({owner}) => owner === this);
        if (index < 0) return;
        const [{modal}] = modalLayers.splice(index, 1);
        modal.remove();
        updateModalLayers();

        if (!modalLayers.length) {
            const bodyBlackout = document.querySelector(SELECTOR_BLACKOUT);
            if (bodyBlackout) {
                bodyBlackout.classList.remove('is-blacked-out');
                bodyBlackout.removeEventListener('click', closeSingleModal);
            }
            document.querySelector(SELECTOR_CLICKBLOCK)?.removeEventListener('click', closeTopModal);
            document.body.style.overflow = overflowBeforeModal;
            if (window.scrollY !== scrollBeforeModal) {
                window.scrollTo(0, scrollBeforeModal);
            }
        }
    }

    _openModal() {
        const modal = document.querySelector(`[data-popup-modal="${this._modalId}"]`).cloneNode(true);
        if (!modal) {
            throw new Error(`Modal with ID "${this._modalId}" not found.`);
        }
        modal.classList.add('is--visible');
        this._addModalLayer(modal);
        const closeButton = modal.querySelector(SELECTOR_CLOSE_BUTTON);
        this._addDialogElement('closeButton', closeButton, 'click', this._closeModal);

        return modal;
    }

    _closeModal() {
        // If promise has not been resolved yet, resolve it with null
        if (this._resolve !== null) {
            this._resolve(null);
            this._resolve = null;
            this._reject = null;
        }

        if (this._currentModal) {
            if (this._trap) {
                this._trap.deactivate({returnFocus: modalLayers.at(-1)?.owner === this});
                this._trap = null;
            }
            this._removeModalLayer();
            this._removeAllDialogElements();
            this._currentModal.classList.remove('is--visible');
            this._currentModal = null;
        }
    }

    _returnValue(value) {
        this._resolve?.(value);
        this._resolve = null;
        this._reject = null;
        this._closeModal();
    }

    isOpen() {
        return this._currentModal !== null;
    }

    isVisible() {
        var style = window.getComputedStyle(this._currentModal);
        return style.display !== 'none';
    }

    close() {
        this._closeModal();
    }

    getModal() {
        if (this._currentModal) {
            return this._currentModal;
        }
        throw Error("Modal has not been opened yet. No instance available");
    }

    async open() {
        if (this.isOpen()) this.close();
        this._currentModal = this._openModal();

        let p = new Promise((resolve, reject) => {
            this._resolve = resolve;
            this._reject = reject;
        });

        if (this._trap) {
            this._trap.activate();
        }
        return p;
    }
}

class MessageModal extends GenericModal {
    async open(message, {plainText = false} = {}) {
        let p = super.open();
        const okButton = this._currentModal.querySelector("button.ok-button");
        this._addDialogElement('okButton', okButton, 'click', this._closeModal);
        const messageElement = this._currentModal.querySelector("#message");
        if (plainText) {
            messageElement.textContent = message;
        } else {
            messageElement.innerHTML = message;
        }

        return p;
    }
}

class InputModal extends GenericModal {
    _handleOkButton(event) {
        this._returnValue(this._getElement('inputValueField').value);
    }

    async open(message, defaultValue="") {
        let p = super.open();
        const cancelButton = this._currentModal.querySelector("button.cancel-button");
        this._addDialogElement('cancelButton', cancelButton, 'click', this._closeModal);
        const okButton = this._currentModal.querySelector("button.ok-button");
        this._addDialogElement('okButton', okButton, 'click', this._handleOkButton);
        const inputValueField = this._currentModal.querySelector("#inputvalue");
        this._addDialogElement('inputValueField', inputValueField);
        this._setElementValue('inputValueField', defaultValue);
        this._currentModal.querySelector("#message").innerHTML = message;

        return p;
    }
}

class ProgressDialog extends GenericModal {
    async open() {
        let p = super.open();
        while (!this.isVisible()) {
            await sleep(10);
        }
        this.setPercentage(0);
        return p;
    }

    setStatus(message) {
        this._currentModal.querySelector("#status").innerHTML = message;
    }

    setPercentage(percentage) {
        percentage = Math.round(percentage);
        this._currentModal.querySelector("#percentage").innerHTML = `${percentage}%`;
        this._currentModal.querySelector("progress").value = percentage / 100;
    }
}

class UnsavedDialog extends GenericModal {
    _handleSaveButton() {
        this._returnValue(true);
    }

    _handleDontSaveButton() {
        this._returnValue(false);
    }

    async open(message) {
        let p = super.open();
        const cancelButton = this._currentModal.querySelector("button.cancel-button");
        this._addDialogElement('cancelButton', cancelButton, 'click', this._closeModal);
        const saveButton = this._currentModal.querySelector("button.ok-button");
        this._addDialogElement('saveButton', saveButton, 'click', this._handleSaveButton);
        const dontSaveButton = this._currentModal.querySelector("button.not-ok-button");
        this._addDialogElement('dontSaveButton', dontSaveButton, 'click', this._handleDontSaveButton);
        this._currentModal.querySelector("#message").innerHTML = message;

        return p;
    }
}

// Returns the value of the clicked Button except cancel
// (This should eventually replace the UnsavedDialog and possibly the MessageModal)
class ButtonValueDialog extends GenericModal {
    _handleOtherButton(event) {
        let button = event.target;
        if (button.tagName.toLowerCase() !== 'button') {
            button = button.parentNode;
        }
        this._returnValue(button.value);
    }

    async open(message = null) {
        let p = super.open();
        let buttons = this._currentModal.querySelectorAll("button");
        buttons.forEach((button) => {
            if (button.classList.contains("cancel-button")) {
                this._addDialogElement('cancelButton', button, 'click', this._closeModal);
            } else {
                const buttonName = button.id.replace(/-([a-z])/g, (g) => {
                    return g[1].toUpperCase();
                }) + 'Button';
                this._addDialogElement(buttonName, button, 'click', this._handleOtherButton);
            }
        });

        const msgElement = this._currentModal.querySelector("#message");
        if (message && msgElement) {
            msgElement.innerHTML = message;
        }

        return p;
    }
}

// Report a failed device-info read in the dialog. Without this the read's
// rejection escapes as an unhandled promise rejection and the dialog is simply
// left blank, which reads as "the device answered with nothing" rather than
// "we never reached the device".
function showDeviceInfoError(modal, error) {
    console.error("Unable to read device info:", error);
    const msgElement = modal.querySelector("#message");
    if (msgElement) {
        const detail = error instanceof BLEFileTransferTimeoutError
            ? error.message
            : "The connection to the device was lost.";
        msgElement.textContent = `Could not read device information. ${detail}`;
    }
}

class DiscoveryModal extends GenericModal {
    async _getVersionInfo() {
        let deviceInfo;
        try {
            deviceInfo = await this._showBusy(this._fileHelper.versionInfo());
        } catch (error) {
            showDeviceInfoError(this._currentModal, error);
            return;
        }
        this._currentModal.querySelector("#version").textContent = deviceInfo.version;
        const boardLink = this._currentModal.querySelector("#board");
        boardLink.href = `https://circuitpython.org/board/${deviceInfo.board_id}/`;
        boardLink.textContent = deviceInfo.board_name;
        const hostname = this._currentModal.querySelector("#hostname");
        let port = `${deviceInfo.port != 80 ? ':' + deviceInfo.port : ''}`;
        hostname.href = `http://${deviceInfo.hostname}.local${port}/code/`;
        hostname.textContent = deviceInfo.hostname;
        let ip = this._currentModal.querySelector("#ip");
        ip.href = `http://${deviceInfo.ip + port}/code/`;
        ip.textContent = deviceInfo.ip;
        this._currentModal.querySelector("#builddate").textContent = deviceInfo.build_date;
        this._currentModal.querySelector("#mcuname").textContent = deviceInfo.mcu_name;
        this._currentModal.querySelector("#boardid").textContent = deviceInfo.board_id;
        this._currentModal.querySelector("#uid").textContent = deviceInfo.uid;
        const updateContainer = this._currentModal.querySelector("#firmware-update");
        if (updateContainer) {
            renderFirmwareSuggestions(updateContainer, deviceInfo);
        }
    }

    async _refreshDevices() {
        const otherDevices = await this._showBusy(this._fileHelper.otherDevices());
        let newDevices = [];
        if (otherDevices.total == 0) {
            let span = document.createElement("span");
            span.textContent = "No other devices found.";
            newDevices.push(span);
        } else {
            for (let device of otherDevices.devices) {
                let a = document.createElement("a");
                let port = `${device.port != 80 ? ':' + device.port : ''}`;
                let server = isIp() ? device.ip : device.hostname + ".local";
                a.setAttribute("device-host", `${server}${port}`);
                a.addEventListener("click", (event) => {
                    let clickedItem = event.target;
                    if (clickedItem.tagName.toLowerCase() != "a") {
                        clickedItem = clickedItem.parentNode;
                    }
                    let deviceHost = clickedItem.getAttribute("device-host");
                    switchDevice(deviceHost, this._docState);
                });
                a.textContent = `${device.instance_name} (${device.hostname})`;
                newDevices.push(a);
            }
        }
        this._currentModal.querySelector("#devices").replaceChildren(...newDevices);
    }

    async open(workflow, documentState) {
        this._workflow = workflow;
        this._fileHelper = workflow.fileHelper;
        this._showBusy = workflow.showBusy.bind(workflow);
        this._docState = documentState;

        let p = super.open();
        const okButton = this._currentModal.querySelector("button.ok-button");
        this._addDialogElement('okButton', okButton, 'click', this._closeModal);

        const refreshIcon = this._currentModal.querySelector("i.refresh");
        this._addDialogElement('refreshIcon', refreshIcon, 'click', this._refreshDevices);

        await this._getVersionInfo();
        await this._refreshDevices();
        return p;
    }
}

class DeviceInfoModal extends GenericModal {
    async _getDeviceInfo() {
        const modal = this._currentModal;
        const fileHelper = this._fileHelper;
        modal.querySelector("#message").textContent = "";
        let deviceInfo;
        try {
            deviceInfo = await this._showBusy(fileHelper.versionInfo());
        } catch (error) {
            if (this._currentModal === modal && this._fileHelper === fileHelper) {
                showDeviceInfoError(modal, error);
            }
            return;
        }
        if (this._currentModal !== modal || this._fileHelper !== fileHelper) {
            return;
        }
        if (!deviceInfo?.version && !deviceInfo?.board_name) {
            modal.querySelector("#message").textContent =
                "The board did not return device information. Close this dialog and select Info to try again.";
            return;
        }
        modal.querySelector("#version").textContent = deviceInfo.version;
        const boardLink = modal.querySelector("#board");
        boardLink.href = `https://circuitpython.org/board/${deviceInfo.board_id}/`;
        boardLink.textContent = deviceInfo.board_name;
        modal.querySelector("#builddate").textContent = deviceInfo.build_date;
        modal.querySelector("#mcuname").textContent = deviceInfo.mcu_name;
        modal.querySelector("#boardid").textContent = deviceInfo.board_id;
        modal.querySelector("#uid").textContent = deviceInfo.uid;
        const updateContainer = modal.querySelector("#firmware-update");
        if (updateContainer) {
            renderFirmwareSuggestions(updateContainer, deviceInfo);
        }
    }

    async open(workflow, documentState) {
        this._workflow = workflow;
        this._fileHelper = workflow.fileHelper;
        this._showBusy = workflow.showBusy.bind(workflow);
        this._docState = documentState;

        let p = super.open();
        const okButton = this._currentModal.querySelector("button.ok-button");
        this._addDialogElement('okButton', okButton, 'click', this._closeModal);

        const refreshIcon = this._currentModal.querySelector("i.refresh");
        this._addDialogElement('refreshIcon', refreshIcon, 'click', this._refreshDevices);

        await this._getDeviceInfo();
        return p;
    }
}

export {
    GenericModal,
    MessageModal,
    ButtonValueDialog,
    UnsavedDialog,
    DiscoveryModal,
    ProgressDialog,
    DeviceInfoModal,
    InputModal
};
