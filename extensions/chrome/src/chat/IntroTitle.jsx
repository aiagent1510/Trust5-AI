import React from "react";
import "./IntroTitle.css";

const STARTER_PROMPTS = [
    {
        title: "Make sense of something",
        detail: "Explain a complex topic in plain English",
        prompt: "Explain a complex topic in plain English. Ask me which topic if I have not named one yet.",
    },
    {
        title: "Plan my next steps",
        detail: "Turn a goal into a practical checklist",
        prompt: "Help me turn a goal into a practical checklist. Ask what I am trying to accomplish if I have not said.",
    },
];

const IntroTitle = ({ onPromptSelect = () => {} }) => (
    <div className="intro-title">
        <h1>What can I help with?</h1>
        <p>Ask a question, explore an idea, or get something done.</p>
        <div className="intro-prompt-suggestions" aria-label="Try a starter prompt">
            {STARTER_PROMPTS.map((item) => (
                <button key={item.title} type="button" className="intro-prompt-card" onClick={() => onPromptSelect(item.prompt)}>
                    <strong>{item.title}</strong>
                    <span>{item.detail}</span>
                </button>
            ))}
        </div>
    </div>
);

export default IntroTitle;
