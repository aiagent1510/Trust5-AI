"use strict";
function getOriginPattern(value) {
 let url; try { url = new URL(String(value || "")); } catch (_) { return null; }
 if (!["http:","https:"].includes(url.protocol) || !url.hostname || url.username || url.password) return null;
 if (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]") return url.protocol + "//" + url.hostname + "/*";
 if (!/^[a-z0-9.-]+$/i.test(url.hostname) || url.hostname.startsWith(".") || url.hostname.endsWith(".")) return null;
 return url.protocol + "//" + url.hostname + "/*";
}
function isSupportedPageUrl(value) { return getOriginPattern(value) !== null; }
function permissionForTab(tab) {
 if (!tab || !Number.isInteger(tab.id)) { const e = new Error("A browser tab must be selected before granting website access."); e.code="TAB_REQUIRED"; throw e; }
 const pattern=getOriginPattern(tab.url);
 if (!pattern) { const e=new Error("Trust5 can only request access to a normal HTTP or HTTPS website."); e.code="UNSUPPORTED_URL"; throw e; }
 return {tabId:tab.id,originPattern:pattern,host:new URL(tab.url).hostname};
}
module.exports={getOriginPattern,isSupportedPageUrl,permissionForTab};
