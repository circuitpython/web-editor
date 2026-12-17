// This file is needed and loaded by https://github.com/adafruit/circuitpython/blob/main/supervisor/shared/web_workflow/static/code.html

const BETA_SITE = "https://code-beta.circuitpython.org";

// Use the production editor unless the board is embedded by beta.
let SITE = "https://code.circuitpython.org";
if (location.hostname == "localhost" || location.hostname == "127.0.0.1") {
    // For development purposes
    SITE = `${location.protocol}//${location.host}`;
} else if (window.parent !== window
        && new URLSearchParams(location.hash.slice(1)).get("embedded-parent") === BETA_SITE) {
    SITE = BETA_SITE;
}

async function fetchLocation(location, options = {}) {
    let fetchOptions = {
        ...options
    };

    const response = await fetch(new URL(location, SITE), fetchOptions);

    if (!response.ok) {
        throw new Error(response.statusText);
    }

    return response.text();
}

function replaceAssetLinks(code) {
    code = code.replace(/srcset="(.*? 1x)(,\n?\s*)(.*? 2x)(,\n?\s*)(.*? 3x)"/gmi, (all, a, b, c, d, e) => {
        return `srcset="${SITE}${a}${b}${SITE}/${c}${d}${SITE}/${e}"`;
    });

    code = code.replace(/(href|src|srcset)="(\/assets\/.*?)"/gmi, (all, a, b) => {
        return `${a}="${SITE}${b}"`;
    });
    return code;
}

function getTitle(code) {
    let titleTag = code.match(/<title>(.*?)<\/title>/);
    if (titleTag) return titleTag[1];
    return null;
}

async function loadEditor() {
    const html = replaceAssetLinks(await fetchLocation("/"));
    const title = getTitle(html);
    document.body.innerHTML = html;
    if (title) document.title = title;

    loadNextScript(Array.from(document.getElementsByTagName("script")));
}

function loadNextScript(scriptElements) {
    function getNextScript() {
        if (scriptElements.length == 0) {
            return null;
        }
        return scriptElements.shift();
    }

    let script = getNextScript();

    if (!script) {
        // Wait until above scripts have run, then trigger the window load
        document.dispatchEvent(new Event("DOMContentLoaded"));
        return;
    }

    // We're only running external scripts
    if (!script.src || !script.src.startsWith(SITE)) {
        loadNextScript(scriptElements);
    }
    // Create a replacement for it
    let newScript = document.createElement('script');
    newScript.src = script.src;
    newScript.onload = () => {
        loadNextScript(scriptElements);
    };
    if (script.type) {
        newScript.type = script.type;
    }

    // Remove the existing script from the DOM and Start the script
    script.parentNode.removeChild(script);
    document.documentElement.appendChild(newScript);
}

// Let beta own its startup, including if this file is later shared by both hosts.
if (SITE === BETA_SITE && new URL(import.meta.url).origin !== BETA_SITE) {
    await import(`${BETA_SITE}/assets/js/device.js`);
} else {
    await loadEditor();
}
