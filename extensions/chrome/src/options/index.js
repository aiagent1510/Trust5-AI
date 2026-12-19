import React from "react";
import { createRoot } from "react-dom/client";
import Options from "./Options";
import CompanionSecurityPanel from "./CompanionSecurityPanel";
import VoiceProviderPanel from "./VoiceProviderPanel";
import UpdateCenterPanel from "./UpdateCenterPanel";

// Initialize the options page
const root = createRoot(document.getElementById("root"));
root.render(<><UpdateCenterPanel /><Options /><VoiceProviderPanel /><CompanionSecurityPanel /></>);
