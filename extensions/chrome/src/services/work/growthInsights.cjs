// Local-only aggregation for the opt-in Trust5 Growth dashboard. No content is transmitted.
function buildGrowthSummary(storage = {}, now = Date.now()) {
    const chats = Object.entries(storage || {}).filter(([key, value]) => key.startsWith("trust5.chat.") && Array.isArray(value));
    let userMessages = 0;
    const activeDates = new Set();
    for (const [, messages] of chats) {
        for (const message of messages) {
            if (message?.type !== "user") continue;
            userMessages += 1;
            const time = Date.parse(message.createdAt || message.timestamp || "");
            if (Number.isFinite(time)) activeDates.add(new Date(time).toISOString().slice(0, 10));
        }
    }
    const today = new Date(now);
    const cells = [];
    for (let i = 364; i >= 0; i -= 1) {
        const day = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - i));
        const date = day.toISOString().slice(0, 10);
        cells.push({ date, active: activeDates.has(date) });
    }
    let streakDays = 0;
    for (let i = 0; i < cells.length; i += 1) {
        const date = cells[cells.length - 1 - i].date;
        if (activeDates.has(date)) streakDays += 1;
        else if (i === 0) continue; // A current-day gap still allows a streak through yesterday.
        else break;
    }
    return { sessionCount: chats.filter(([, messages]) => messages.length > 0).length, userMessageCount: userMessages, activeDayCount: cells.filter((cell) => cell.active).length, streakDays, cells };
}

module.exports = { buildGrowthSummary };
