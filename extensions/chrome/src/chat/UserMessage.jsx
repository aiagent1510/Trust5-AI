import React from "react";
import "./ChatStyles.css";

const UserMessage = ({ text, images = [] }) => {
    return (
        <div className="user-message">
            <div className="message-bubble">{text}{images.map((image, index) => <img key={index} className="user-shared-frame" src={`data:${image.mimeType};base64,${image.data}`} alt="User-shared screen frame" />)}</div>
        </div>
    );
};

export default UserMessage;
