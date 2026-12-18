import React from "react";
import "./ChatStyles.css";

const UserMessage = ({ text, timestamp }) => {
    const timeStamp = timestamp || new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    return (
        <div className="user-message">
            <div className="message-header">
                <span className="message-role">You</span>
                <span className="message-time">{timeStamp}</span>
            </div>
            <div className="message-bubble">{text}</div>
        </div>
    );
};

export default UserMessage;
