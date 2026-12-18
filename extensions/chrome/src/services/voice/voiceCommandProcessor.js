/**
 * Voice command processor for Trust5.
 * Listens for spoken trigger phrases and maps them to Trust5 tool actions.
 * Works with live voice sessions and microphone input.
 */

const VOICE_COMMANDS = [
    { pattern: /(create|make|new)\s+project\s+(.+)/i, action: "createProject", extract: (m) => m[2] },
    { pattern: /(add|save)\s+(this|that)\s+(to|into)\s+(the\s+)?project/i, action: "addToProject" },
    { pattern: /(search|find|lookup)\s+(in|for)\s+(.+)/i, action: "searchKnowledge", extract: (m) => m[3] },
    { pattern: /(remember|save|note)\s+(.+)/i, action: "saveMemory", extract: (m) => m[2] },
    { pattern: /(switch|change)\s+model\s+to\s+(.+)/i, action: "switchModel", extract: (m) => m[2] },
    { pattern: /(stop|cancel)\s+(all\s+)?work/i, action: "stopWorkQueue" },
    { pattern: /(share|show)\s+screen/i, action: "shareScreen" },
    { pattern: /(ask|tell)\s+about\s+screen/i, action: "askAboutScreen" },
    { pattern: /(regenerate|try again)/i, action: "regenerate" },
    { pattern: /(clear|reset)\s+(chat|conversation)/i, action: "clearChat" },
];

/**
 * Process a voice transcript and return matching voice commands.
 * @param {string} transcript - The spoken text
 * @returns {Array<{action: string, params: any}>} Matched commands
 */
export function processVoiceCommands(transcript) {
    if (!transcript || !transcript.trim()) return [];
    
    const matched = [];
    for (const cmd of VOICE_COMMANDS) {
        const match = transcript.match(cmd.pattern);
        if (match) {
            const params = cmd.extract ? cmd.extract(match) : null;
            matched.push({ action: cmd.action, params, original: transcript });
        }
    }
    return matched;
}

/**
 * Execute a voice command through the appropriate Trust5 service.
 * This is called from the chat/voice layer when a command is recognized.
 * @param {string} action - The command action
 * @param {any} params - Extracted parameters
 * @param {Object} context - Context with dispatch functions
 * @returns {Promise<string>} Result message
 */
export async function executeVoiceCommand(action, params, context = {}) {
    const {
        onCreateProject,
        onAddToProject,
        onSearchKnowledge,
        onSaveMemory,
        onSwitchModel,
        onStopWorkQueue,
        onShareScreen,
        onAskAboutScreen,
        onRegenerate,
        onClearChat,
    } = context;

    switch (action) {
        case "createProject":
            if (onCreateProject && params) {
                await onCreateProject(params);
                return "Created project: " + params;
            }
            return "I can create a project for you. Say 'create project' followed by a name.";
        case "addToProject":
            if (onAddToProject) {
                await onAddToProject();
                return "Adding to active project.";
            }
            return "No active project found. Create one first.";
        case "searchKnowledge":
            if (onSearchKnowledge && params) {
                await onSearchKnowledge(params);
                return "Searching knowledge library for: " + params;
            }
            return "What would you like me to search for?";
        case "saveMemory":
            if (onSaveMemory && params) {
                await onSaveMemory(params);
                return "Saved to memory: " + params;
            }
            return "What should I remember?";
        case "switchModel":
            if (onSwitchModel && params) {
                await onSwitchModel(params);
                return "Switching model to: " + params;
            }
            return "Which model would you like to use?";
        case "stopWorkQueue":
            if (onStopWorkQueue) {
                await onStopWorkQueue();
                return "Stopped all work queue tasks.";
            }
            return "No work queue tasks running.";
        case "shareScreen":
            if (onShareScreen) {
                await onShareScreen();
                return "Starting screen sharing.";
            }
            return "Screen sharing not available.";
        case "askAboutScreen":
            if (onAskAboutScreen) {
                await onAskAboutScreen();
                return "Asking about your screen.";
            }
            return "Start screen sharing first.";
        case "regenerate":
            if (onRegenerate) {
                await onRegenerate();
                return "Regenerating response.";
            }
            return "Nothing to regenerate.";
        case "clearChat":
            if (onClearChat) {
                await onClearChat();
                return "Cleared conversation.";
            }
            return "Could not clear conversation.";
        default:
            return "I didn't understand that voice command.";
    }
}

export { VOICE_COMMANDS };
