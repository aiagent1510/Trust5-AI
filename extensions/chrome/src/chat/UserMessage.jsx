import React from "react";
import "./ChatStyles.css";

const UserMessage = ({ text, images = [], knowledgeSources = [] }) => {
    return (
        <div className="user-message">
            <div className="message-bubble">{text}{images.map((image, index) => <img key={index} className="user-shared-frame" src={`data:${image.mimeType};base64,${image.data}`} alt="User-shared screen frame" />)}</div>
            {knowledgeSources.length > 0 && <details className="trust5-knowledge-evidence"><summary>Knowledge sources provided · {knowledgeSources.length}</summary><ul>{knowledgeSources.map((source, index) => <li key={index}><strong>{source.sourceRef}</strong><p>{source.content}</p></li>)}</ul></details>}
        </div>
    );
};

export default UserMessage;
