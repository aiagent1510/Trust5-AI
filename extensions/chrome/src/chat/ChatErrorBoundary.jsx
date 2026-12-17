import React from "react";

/** Keep a render-time error from turning the entire sidebar into a blank panel. */
export default class ChatErrorBoundary extends React.Component {
    constructor(props) {
        super(props);
        this.state = { hasError: false, message: "" };
    }

    static getDerivedStateFromError(error) {
        return { hasError: true, message: error && error.message ? String(error.message) : "Unexpected interface error." };
    }

    componentDidCatch(error, info) {
        console.error("[Trust5] Chat interface crashed:", error, info && info.componentStack);
    }

    handleReload = () => window.location.reload();

    render() {
        if (!this.state.hasError) return this.props.children;
        return (
            <main role="alert" aria-live="assertive" style={{
                minHeight: "100vh", boxSizing: "border-box", padding: "32px 22px",
                display: "flex", flexDirection: "column", justifyContent: "center",
                alignItems: "center", gap: "14px", background: "#f5faf6",
                color: "#173b2d", fontFamily: "Inter, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif",
                textAlign: "center"
            }}>
                <div style={{ width: "52px", height: "52px", borderRadius: "16px", display: "grid",
                    placeItems: "center", background: "#e5f2e8", color: "#087347", fontSize: "25px",
                    fontWeight: 800 }}>!</div>
                <h1 style={{ margin: 0, fontSize: "19px" }}>Trust5 hit a problem</h1>
                <p style={{ maxWidth: "340px", margin: 0, color: "#63776a", fontSize: "13px", lineHeight: 1.55 }}>
                    The chat interface stopped unexpectedly. Your locally saved conversations have not been cleared.
                    Reload Trust5 to try again.
                </p>
                <pre style={{ maxWidth: "100%", maxHeight: "120px", overflow: "auto", whiteSpace: "pre-wrap",
                    overflowWrap: "anywhere", padding: "10px 12px", border: "1px solid #dce9df",
                    borderRadius: "10px", background: "#fff", color: "#76504b", fontSize: "11px",
                    textAlign: "left" }}>{this.state.message}</pre>
                <button type="button" onClick={this.handleReload} style={{
                    border: 0, borderRadius: "10px", padding: "11px 18px",
                    background: "#08794c", color: "#fff", fontWeight: 700, cursor: "pointer"
                }}>Reload Trust5</button>
            </main>
        );
    }
}
