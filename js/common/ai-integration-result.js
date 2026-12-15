const INVALID_FILENAME_CHARACTERS = /[<>:"/\\|?*\p{Cc}\p{Cf}]/u;
const RESERVED_DEVICE_NAME = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/i;
export const MAX_AI_SOURCE_BYTES = 64 * 1024;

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
