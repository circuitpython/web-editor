const INVALID_FILENAME_CHARACTERS = /[<>:"/\\|?*\p{Cc}\p{Cf}]/u;
const RESERVED_DEVICE_NAME = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/i;
export const MAX_AI_SOURCE_BYTES = 64 * 1024;
export const MAX_AI_TRACEBACK_BYTES = 16 * 1024;
const MAX_AI_EXPLANATION_BYTES = 16 * 1024;
const MAX_AI_SUMMARY_BYTES = 1024;
const MAX_AI_FILES = 16;
const MAX_AI_PATH_BYTES = 1024;

// Shared by the local provider adapter and browser before invoking Save As.
// Accept one portable Python filename, never a path or a normalized substitute.
export function isAiSaveFilename(name) {
    if (typeof name !== "string" || name !== name.trim() || !/\.py$/i.test(name)
        || name.length <= 3 || INVALID_FILENAME_CHARACTERS.test(name)
        || new TextEncoder().encode(name).byteLength > 255) return false;
    const basename = name.slice(0, -3);
    if (/^[. ]+$/.test(basename)) return false;
    const firstStem = name.split(".", 1)[0].trimEnd();
    return !RESERVED_DEVICE_NAME.test(firstStem);
}

export function readAiEdit(result) {
    const {source, format = false, saveAs = null} = result ?? {};
    if ((source !== null && typeof source !== "string") || typeof format !== "boolean"
            || (saveAs !== null && !isAiSaveFilename(saveAs))) {
        throw new Error("The provider returned an invalid edit or editor command.");
    }
    if (source !== null && new TextEncoder().encode(source).byteLength > MAX_AI_SOURCE_BYTES) {
        throw new Error("The provider returned more than 64 KiB of Python code.");
    }
    return {source, format, saveAs};
}

// Optional display text is separate from the edit sent to the editor.
export function readAiEditSummary(result) {
    const summary = typeof result?.summary === "string" ? result.summary.trim() : "";
    return new TextEncoder().encode(summary).byteLength <= MAX_AI_SUMMARY_BYTES ? summary : "";
}

function hasFields(value, fields) {
    return value && typeof value === "object" && !Array.isArray(value)
        && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
}

export function readAiTraceback(text) {
    if (typeof text !== "string" || !text.trim()) {
        throw new Error("The traceback is missing or invalid.");
    }
    if (new TextEncoder().encode(text).byteLength > MAX_AI_TRACEBACK_BYTES) {
        throw new RangeError("The traceback exceeds the 16 KiB limit.");
    }
    return text;
}

export function readAiExplanation(result) {
    if (!hasFields(result, ["explanation"]) || typeof result.explanation !== "string" || !result.explanation.trim()) {
        throw new Error("The provider returned an invalid traceback explanation.");
    }
    if (new TextEncoder().encode(result.explanation).byteLength > MAX_AI_EXPLANATION_BYTES) {
        throw new RangeError("The traceback explanation exceeds 16 KiB.");
    }
    return result.explanation;
}

export function readAiFiles(files) {
    if (!Array.isArray(files) || !files.length || files.length > MAX_AI_FILES) {
        throw new Error(`Share between 1 and ${MAX_AI_FILES} open Python tabs.`);
    }
    const encoder = new TextEncoder();
    const ids = new Set();
    let bytes = 0;
    for (const file of files) {
        if (!hasFields(file, ["id", "path", "source"]) || typeof file.id !== "string"
                || !/^[1-9][0-9]*$/.test(file.id) || Number(file.id) > MAX_AI_FILES || ids.has(file.id)
                || typeof file.path !== "string" || !file.path.trim() || /\p{Cc}/u.test(file.path)
                || encoder.encode(file.path).byteLength > MAX_AI_PATH_BYTES || typeof file.source !== "string") {
            throw new Error("Invalid open Python tab data.");
        }
        ids.add(file.id);
        bytes += encoder.encode(file.source).byteLength;
        if (bytes > MAX_AI_SOURCE_BYTES) throw new RangeError("Open Python tabs exceed 64 KiB of UTF-8 source in total.");
    }
    return files;
}

export function readAiWorkspaceEdit(result, files) {
    if (!hasFields(result, ["edits"]) || !Array.isArray(result.edits) || result.edits.length > files.length) {
        throw new Error("The provider returned invalid edits for the open Python tabs.");
    }
    const ids = new Set(files.map(file => file.id));
    const encoder = new TextEncoder();
    let bytes = 0;
    for (const edit of result.edits) {
        if (!hasFields(edit, ["id", "source"]) || typeof edit.source !== "string" || !ids.delete(edit.id)) {
            throw new Error("The provider returned invalid edits for the open Python tabs.");
        }
        bytes += encoder.encode(edit.source).byteLength;
        if (bytes > MAX_AI_SOURCE_BYTES) throw new RangeError("The provider returned more than 64 KiB of Python code across the edits.");
    }
    return {edits: result.edits};
}
