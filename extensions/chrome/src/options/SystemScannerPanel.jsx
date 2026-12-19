import React, { useEffect, useState } from "react";
import { scanPairedCompanionSystem, DEFAULT_URL as DEFAULT_COMPANION_URL } from "../services/work/companionClient";
import storageManager from "../services/storage/storageManager";
import { StorageCategoryEnum as C } from "../services/storage/enums";
import { requestOriginAccess } from "../services/work/sitePermissionClient";
import "./SystemScannerPanel.css";
function formatBytes(value) {
    const bytes = Number(value);
    if (!Number.isFinite(bytes) || bytes < 0) return "Unknown";
    if (bytes === 0) return "0 B";
    const units = ["B", "KB", "MB", "GB", "TB"];
    const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
    return (bytes / Math.pow(1024, index)).toFixed(index > 1 ? 1 : 0) + " " + units[index];
}
function InventoryList({ items, empty, render }) {
    if (!items?.length) return <p className="trust5-scan-empty">{empty}</p>;
    return <ul className="trust5-scan-list">{items.map((item, index) => <li key={item.id || item.name || index}>{render(item)}</li>)}</ul>;
}
export default function SystemScannerPanel() {
    const [scan, setScan] = useState(null);
    const [status, setStatus] = useState("Ready to scan this computer.");
    const [busy, setBusy] = useState(false);
    const [companionBaseUrl, setCompanionBaseUrl] = useState(DEFAULT_COMPANION_URL);
    useEffect(() => {
        storageManager.getValue(C.Preferences, "companionBaseUrl").then((value) => {
            if (value) setCompanionBaseUrl(value);
        }).catch(() => {});
    }, []);
    const runScan = async () => {
        setBusy(true);
        setStatus("Scanning the computer running Windows Companion…");
        try {
            await requestOriginAccess(companionBaseUrl || DEFAULT_COMPANION_URL);
            const result = await scanPairedCompanionSystem();
            setScan(result);
            setStatus("Scan completed · " + new Date(result.scannedAt).toLocaleString());
        } catch (error) { setStatus("Scan failed · " + error.message); }
        finally { setBusy(false); }
    };
    return <div className="trust5-system-scan">
        <section className="trust5-card">
            <div className="trust5-section-heading"><div><h2>Scan PC / Laptop</h2><p>Inventory the computer running the paired Trust5 Windows Companion. This is a read-only scan of this machine, not the whole network.</p></div></div>
            <div className="trust5-scan-toolbar"><button type="button" onClick={runScan} disabled={busy}>{busy ? "Scanning…" : scan ? "Scan again" : "Start PC scan"}</button><span className="trust5-progress" role="status" aria-live="polite">{status}</span></div>
            {!scan && <p className="trust5-footnote">Pair the Windows Companion in the Windows Companion settings first. Trust5 will not inspect credential files, browser data or personal document contents.</p>}
            {scan && <>
                <div className="trust5-scan-machine">
                    <div><small>COMPUTER</small><strong>{scan.machine?.hostname || "Unknown host"}</strong></div>
                    <div><small>OPERATING SYSTEM</small><strong>{scan.machine?.platform} · {scan.machine?.release}</strong></div>
                    <div><small>ARCHITECTURE</small><strong>{scan.machine?.architecture}</strong></div>
                </div>
                <div className="trust5-scan-grid">
                    <section><h3>Hardware</h3>
                        <p><strong>CPU:</strong> {scan.hardware?.cpu?.model || "Unknown"}</p>
                        <p><strong>Logical cores:</strong> {scan.hardware?.cpu?.logicalCores ?? "Unknown"}</p>
                        <p><strong>Memory:</strong> {formatBytes(scan.hardware?.memory?.totalBytes)} total · {formatBytes(scan.hardware?.memory?.freeBytes)} available</p>
                        <h4>Graphics</h4><InventoryList items={scan.hardware?.gpu} empty="No GPU details detected." render={(gpu) => <span>{gpu.name}{gpu.driverVersion ? " · driver " + gpu.driverVersion : ""}{gpu.memoryBytes ? " · " + formatBytes(gpu.memoryBytes) : ""}</span>} />
                        <h4>GPU telemetry</h4><InventoryList items={scan.hardware?.gpuTelemetry} empty="NVIDIA temperature and VRAM telemetry unavailable." render={(gpu) => <span>{gpu.name} · {gpu.temperatureC == null ? "temperature unavailable" : gpu.temperatureC + "°C"} · VRAM {gpu.memoryUsedMiB == null ? "?" : gpu.memoryUsedMiB + " MiB"} / {gpu.memoryTotalMiB == null ? "?" : gpu.memoryTotalMiB + " MiB"} · driver {gpu.driverVersion || "unknown"}</span>} />
                        {scan.hardware?.eventHealth && <><h4>Windows event health · last 7 days</h4><p>{scan.hardware.eventHealth.available ? scan.hardware.eventHealth.critical + " critical · " + scan.hardware.eventHealth.error + " error events" : "Windows event log health is unavailable on this machine."}</p><InventoryList items={scan.hardware.eventHealth.latest} empty="No recent critical or error events were returned." render={(event) => <span>{event.timeUtc ? new Date(event.timeUtc).toLocaleString() + " · " : ""}{event.provider || "System"} · Event {event.eventId} · {event.message}</span>} /></>}
                        <h4>Volumes</h4><InventoryList items={scan.hardware?.volumes?.length ? scan.hardware.volumes : scan.hardware?.disks} empty="Disk details unavailable on this system." render={(disk) => <span>{disk.device || disk.name || disk.mount}{disk.label ? " · " + disk.label : ""} · {formatBytes(disk.freeBytes)} free of {formatBytes(disk.sizeBytes ?? disk.totalBytes)}</span>} />
                        <h4>Physical disks</h4><InventoryList items={scan.hardware?.physicalDisks} empty="Physical disk details unavailable." render={(disk) => <span>{disk.model || "Unknown disk"} · {disk.status || disk.healthStatus || "Status unknown"} · {disk.interface || disk.mediaType || "Type unknown"} · {formatBytes(disk.sizeBytes)}</span>} />
                        <h4>Storage health and temperature</h4><InventoryList items={scan.hardware?.storageDevices} empty="Detailed storage health is not exposed by this system." render={(disk) => <span>{disk.model || "Unknown device"} · {disk.healthStatus || "Health unknown"} · {disk.operationalStatus || "Operational status unknown"}{disk.temperatureC != null ? " · " + disk.temperatureC + "°C" : ""}</span>} />
                        {scan.hardware?.battery && <><h4>Battery</h4><p><strong>{scan.hardware.battery.name || "Battery"}:</strong> {scan.hardware.battery.chargePercent == null ? "Charge unknown" : scan.hardware.battery.chargePercent + "% remaining"} · status {scan.hardware.battery.status}</p></>}
                        {scan.hardware?.storageInventoryAvailable === false && <p className="trust5-footnote">Detailed physical storage health is unavailable on this computer; standard disk and volume details are shown where possible.</p>}
                    </section>
                    <section><h3>AI services and models</h3><InventoryList items={scan.aiServices} empty="No local AI services were checked." render={(service) => <div><strong>{service.name}</strong><span className={service.available ? "trust5-scan-state online" : "trust5-scan-state"}>{service.available ? "Available" : "Not detected"}</span>{service.models?.length > 0 && <small>{service.models.join(" · ")}</small>}</div>} /></section>
                    <section><h3>Installed applications</h3><InventoryList items={scan.installedApps} empty="No known AI/development applications found in standard install locations." render={(app) => <div><strong>{app.name}</strong><small>{app.location}</small></div>} /></section>
                    <section><h3>Developer tools</h3><InventoryList items={scan.runtimes} empty="No runtime checks returned." render={(runtime) => <div><strong>{runtime.name}</strong><span className={runtime.available ? "trust5-scan-state online" : "trust5-scan-state"}>{runtime.available ? "Detected" : "Not detected"}</span>{runtime.location && <small>{runtime.location}</small>}</div>} /></section>
                </div>
                <section className="trust5-scan-network"><h3>Network interfaces on this computer</h3><InventoryList items={scan.networkInterfaces} empty="No active network interfaces reported." render={(item) => <span>{item.name} · {item.family} · {item.address}</span>} /></section>
                <p className="trust5-footnote">{scan.scanScope}</p>
            </>}
        </section>
    </div>;
}
