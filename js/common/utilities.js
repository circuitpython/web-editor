// Run the callback and if it doesn't complete in the given time, throw an error
function timeout(callback, ms) {
    return Promise.race([callback(), sleep(ms).then(() => {throw Error("Timed Out");})]);
}

// Sleep for the given number of milliseconds
function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

// Check if the current host is a test host
function isTestHost() {
    return location.hostname == "localhost" || location.hostname == "127.0.0.1";
}

// Build a url hash from the given object parameters
function buildHash(hashParams) {
    let segments = [];
    for (const item in hashParams) {
        segments.push(`${item}=${hashParams[item]}`);
    }
    if (segments.length == 0) {
        return '';
    }

    return '#' + segments.join('&');
}

// Build a url from the given url and extra parameters object
function makeUrl(url, extraParams = {}) {
    let urlParams = {
        ...getUrlParams(),
        ...extraParams
    };
    let oldUrl = new URL(url);
    if (isTestHost()) {
        urlParams.host = oldUrl.hostname;
        return new URL(oldUrl.pathname, `http://${location.host}/`) + buildHash(urlParams);
    }

    return new URL(oldUrl) + buildHash(urlParams);
}

// Check for any local MDNS name, not limited to Circuitpython default names
function isMdns() {
    return location.hostname.endsWith(".local");
}

// Check if the current url is an IP address
function isIp() {
    return location.hostname.search(/([0-9]{1,3}.){4}/gi) == 0;
}

// Check if the current url is a Web Workflow, IP, or Test Address and current path is /code/
function isLocal() {
    return location.hostname == "localhost" || ((isMdns() || isIp()) && location.pathname == "/code/");
}

// Test to see if browser is running on Microsoft Windows OS
function isMicrosoftWindows() {
    // Newer test on Chromium
    if (navigator.userAgentData?.platform === "Windows") {
        return true;
    } else if (navigator.userAgent.includes("Windows")) {
        return true;
    }
    return false;
}

// Test to see if browser is running on Chrome OS
function isChromeOs() {
    if (navigator.userAgent.includes("CrOS")) {
        return true;
    }
    return false;
}

// Test to see if browser is running on Linux (and NOT Chrome OS or Android,
// both of which include "Linux" in their UA strings). Used to gate the
// host-flush wait introduced for issue #229: on Linux the kernel page cache
// can hold writes to a vfat-mounted CIRCUITPY drive for up to ~30s before
// the device sees them, which races a Ctrl-D soft restart.
function isLinux() {
    // Newer test on Chromium browsers.
    if (navigator.userAgentData?.platform) {
        const platform = navigator.userAgentData.platform;
        if (platform === "Linux") {
            return true;
        }
        // userAgentData.platform is authoritative when present: if it says
        // ChromeOS or Android, we are not on "plain Linux" even though the
        // legacy UA below would match.
        return false;
    }
    // Legacy UA fallback: exclude ChromeOS and Android explicitly.
    if (navigator.userAgent.includes("CrOS")) {
        return false;
    }
    if (navigator.userAgent.includes("Android")) {
        return false;
    }
    return navigator.userAgent.includes("Linux");
}

// Parse out the url parameters from the current url
function getUrlParams() {
    // This should look for and validate very specific values
    var hashParams = {};
    if (location.hash) {
        location.hash.substr(1).split("&").forEach(function(item) {hashParams[item.split("=")[0]] = item.split("=")[1];});
    }
    return hashParams;
}

// Get a url parameter by name and optionally remove it from the current url in the process
function getUrlParam(name, remove = true) {
    let urlParams = getUrlParams();
    let paramValue = null;
    if (name in urlParams) {
        paramValue = urlParams[name];
        if (remove) {
            delete urlParams[name];
            let currentURL = new URL(window.location);
            currentURL.hash = buildHash(urlParams);
            window.history.replaceState({}, '', currentURL);
        }
    }

    return paramValue;
}

// Switch to a new url with the current document state and reload the page if the host and path are the same
function switchUrl(url, documentState, backend = null, {preserveUnloadWarning = false} = {}) {
    let params  ={state: encodeURIComponent(JSON.stringify(documentState))}
    if (backend) {
        params.backend = backend;
    }
    let server = makeUrl(url, params);
    let oldHost = window.location.host;
    let oldPath = window.location.pathname;
    if (!preserveUnloadWarning) {
        window.onbeforeunload = () => {};
    }
    window.location.href = server;
    let serverUrl = new URL(server);
    if (serverUrl.host == oldHost && serverUrl.pathname == oldPath) {
        window.location.reload();
    }
}

// Switch to a new device url with the current document state
function switchDevice(deviceHost, documentState) {
    switchUrl(`http://${deviceHost}/code/`, documentState);
}

// Return an uploaded file as an array buffer
function readUploadedFileAsArrayBuffer(inputFile) {
    const reader = new FileReader();

    return new Promise((resolve, reject) => {
        reader.onerror = () => {
            reader.abort();
            reject(new DOMException("Problem parsing input file."));
        };

        reader.onload = () => {
            resolve(reader.result);
        };
        reader.readAsArrayBuffer(inputFile);
    });
};

// Load a setting from local storage with a default value if it doesn't exist
function loadSetting(setting, defaultValue) {
    let value = JSON.parse(window.localStorage.getItem(setting));
    console.log(`Loading setting ${setting} with value ${value}`);
    if (value == null) {
      return defaultValue;
    }

    return value;
}

// Save a setting to local storage
function saveSetting(setting, value) {
    console.log(`Saving setting ${setting} with value ${value}`);
    window.localStorage.setItem(setting, JSON.stringify(value));
}

export {
    isTestHost,
    buildHash,
    makeUrl,
    isMdns,
    isIp,
    isLocal,
    isMicrosoftWindows,
    isChromeOs,
    isLinux,
    getUrlParams,
    getUrlParam,
    timeout,
    sleep,
    switchUrl,
    switchDevice,
    readUploadedFileAsArrayBuffer,
    loadSetting,
    saveSetting
};
