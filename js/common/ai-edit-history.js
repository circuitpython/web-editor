const MAX_ENTRIES = 30;

export function createAiEditHistory() {
    const entries = [];
    let position = 0;
    let nextId = 1;

    function snapshot() {
        return {entries: entries.map(({id, message}) => ({id, message})), position};
    }

    return {
        snapshot,
        record(changes, message) {
            const id = String(nextId++);
            entries.splice(position, entries.length - position, {id, changes, message});
            if (entries.length > MAX_ENTRIES) entries.shift();
            position = entries.length;
            return id;
        },
        move(direction, apply) {
            if (direction !== "undo" && direction !== "redo") throw new Error("Invalid AI history action.");
            const undoing = direction === "undo";
            const entry = entries[undoing ? position - 1 : position];
            if (!entry) return {message: `There is no AI edit to ${direction}.`, history: snapshot()};
            apply(entry.changes);
            position += undoing ? -1 : 1;
            return {message: undoing ? "Undid the AI edit." : "Redid the AI edit.", history: snapshot()};
        },
        clear() {
            entries.length = 0;
            position = 0;
        },
    };
}
