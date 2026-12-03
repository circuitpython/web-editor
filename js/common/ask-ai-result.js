const INVALID_FILENAME_CHARACTERS = /[<>:"/\\|?*\p{Cc}\p{Cf}]/u;
const RESERVED_DEVICE_NAME = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/i;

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
