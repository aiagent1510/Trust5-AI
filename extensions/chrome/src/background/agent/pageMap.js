const STORAGE_PREFIX = "trust5PageMap:";
const MAX_ELEMENTS = 100;
const MAX_TEXT = 14000;

function getResultValue(response) {
    if (response?.exceptionDetails) throw new Error(response.exceptionDetails.text || "Page inspection failed.");
    return response?.result?.value;
}
async function evaluate(debuggerHandler, expression) {
    const response = await debuggerHandler.executeCommand("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    return getResultValue(response);
}
function assertSupportedUrl(url) {
    if (!url || /^(chrome|chrome-extension|edge|about|devtools|view-source):/i.test(url)) throw new Error("Trust5 cannot inspect this browser-internal page.");
}

export async function readPage(debuggerHandler, tabId) {
    if (!debuggerHandler?.isAttached || debuggerHandler.tabId !== tabId) throw new Error("The browser debugger is not attached to the page you asked Trust5 to inspect.");
    const tab = await chrome.tabs.get(tabId);
    assertSupportedUrl(tab.url);
    const expression = "(() => {" +
        "const visible = el => { const r=el.getBoundingClientRect(), s=getComputedStyle(el); return r.width>0 && r.height>0 && s.visibility!=='hidden' && s.display!=='none' && Number(s.opacity)!==0; };" +
        "const selectorFor = el => { if(el.id && document.querySelectorAll('#'+CSS.escape(el.id)).length===1) return '#'+CSS.escape(el.id); const p=[]; let n=el; while(n && n.nodeType===1 && n!==document.documentElement){ let q=n.localName; if(n.parentElement){const a=Array.from(n.parentElement.children).filter(x=>x.localName===n.localName); if(a.length>1) q+=':nth-of-type('+(a.indexOf(n)+1)+')';} p.unshift(q); n=n.parentElement;} return 'body>'+p.join('>'); };" +
        "const els=Array.from(document.querySelectorAll('a,button,input,textarea,select,[role=button],[role=link],[role=checkbox],[role=radio],[role=option],[contenteditable=true]')).filter(el=>visible(el)&&!el.closest('[aria-hidden=true]')).filter(el=>!['password','file','hidden'].includes((el.getAttribute('type')||'').toLowerCase())).slice(0," + MAX_ELEMENTS + ");" +
        "const items=els.map((el,i)=>{const r=el.getBoundingClientRect(), label=(el.getAttribute('aria-label')||el.innerText||el.getAttribute('placeholder')||el.getAttribute('title')||'').trim().replace(/\\s+/g,' ').slice(0,180); return {ref:String(i+1),selector:selectorFor(el),tag:el.localName,role:el.getAttribute('role')||'',label,placeholder:(el.getAttribute('placeholder')||'').slice(0,120),type:(el.getAttribute('type')||'').slice(0,40),href:el instanceof HTMLAnchorElement?el.href:'',disabled:Boolean(el.disabled||el.getAttribute('aria-disabled')==='true'),bounds:{x:Math.round(r.x),y:Math.round(r.y),width:Math.round(r.width),height:Math.round(r.height)}};});" +
        "return JSON.stringify({title:document.title,url:location.href,text:(document.body?.innerText||'').slice(0," + MAX_TEXT + "),items}); })()";
    const raw = await evaluate(debuggerHandler, expression);
    let page;
    try { page = typeof raw === "string" ? JSON.parse(raw) : raw; } catch (_) { throw new Error("Trust5 could not decode the page inspection result."); }
    if (!page || !Array.isArray(page.items)) throw new Error("The page did not return a usable inspection result.");
    const refs = {};
    for (const item of page.items) refs[item.ref] = { selector:item.selector, tag:item.tag, label:item.label, role:item.role, placeholder:item.placeholder };
    await chrome.storage.session.set({ [STORAGE_PREFIX + tabId]: { url:tab.url, refs } });
    return [
        "PAGE: " + (page.title || "(untitled)"), "URL: " + page.url, "",
        "VISIBLE PAGE TEXT:", page.text || "(No readable page text was found.)", "",
        "INTERACTIVE ELEMENT REFERENCES (use click_ref, type_ref or select_ref):",
        ...page.items.map(item => "[" + item.ref + "] " + [item.tag,item.role,item.label,item.placeholder ? "placeholder: "+item.placeholder : "",item.href ? "link: "+item.href : "",item.disabled ? "disabled" : ""].filter(Boolean).join(" | "))
    ].join("\n");
}

export async function actOnPageRef(debuggerHandler, tabId, action, ref, value = "") {
    if (!debuggerHandler?.isAttached || debuggerHandler.tabId !== tabId) throw new Error("The browser debugger is not attached to the page you asked Trust5 to use.");
    const tab = await chrome.tabs.get(tabId);
    assertSupportedUrl(tab.url);
    const key = STORAGE_PREFIX + tabId;
    const stored = (await chrome.storage.session.get(key))[key];
    if (!stored || stored.url !== tab.url) throw new Error("These page references are out of date. Run read_page again before using a reference.");
    const item = stored.refs?.[String(ref)];
    if (!item) throw new Error("Unknown page reference " + String(ref) + ". Run read_page to get current references.");
    if (!["click_ref","type_ref","select_ref"].includes(action)) throw new Error("Unsupported page reference action.");
    const expected = JSON.stringify({tag:item.tag,label:item.label,role:item.role,placeholder:item.placeholder});
    const expression = "(() => {" +
        "const selector=" + JSON.stringify(item.selector) + ", expected=" + expected + ", value=" + JSON.stringify(String(value)) + ", action=" + JSON.stringify(action) + ", ref=" + JSON.stringify(String(ref)) + ";" +
        "const el=document.querySelector(selector); if(!el) return 'STALE: Element no longer exists. Run read_page again.';" +
        "const label=(el.getAttribute('aria-label')||el.innerText||el.getAttribute('placeholder')||el.getAttribute('title')||'').trim().replace(/\\s+/g,' ').slice(0,180);" +
        "if(JSON.stringify({tag:el.localName,label,role:el.getAttribute('role')||'',placeholder:(el.getAttribute('placeholder')||'').slice(0,120)})!==JSON.stringify(expected)) return 'STALE: The page changed. Run read_page again.';" +
        "const r=el.getBoundingClientRect(), s=getComputedStyle(el); if(!(r.width>0&&r.height>0)||s.visibility==='hidden'||s.display==='none') return 'BLOCKED: Element is not visible.'; if(el.disabled||el.getAttribute('aria-disabled')==='true') return 'BLOCKED: Element is disabled.';" +
        "if(action==='click_ref'){if(!(el.matches('a,button,[role=button],[role=link],[role=checkbox],[role=radio]')||el.hasAttribute('onclick'))) return 'BLOCKED: Not an actionable control.'; el.click(); return 'Clicked ['+ref+'] '+label;}" +
        "if(action==='type_ref'){if(!el.matches('input:not([type=password]):not([type=file]):not([type=hidden]),textarea,[contenteditable=true]')) return 'BLOCKED: Not a text-entry field.'; el.focus(); if(el.isContentEditable){el.textContent=value;el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:value}));}else{const p=el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype, set=Object.getOwnPropertyDescriptor(p,'value')?.set;if(!set)return 'BLOCKED: Field cannot be updated.';set.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));} return 'Entered text in ['+ref+'] '+label;}" +
        "if(action==='select_ref'){if(!(el instanceof HTMLSelectElement))return 'BLOCKED: Not a dropdown.';const opt=Array.from(el.options).find(o=>o.value===value||o.text.trim()===value);if(!opt)return 'BLOCKED: No matching option.';el.value=opt.value;el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));return 'Selected '+opt.text+' in ['+ref+'].';} return 'BLOCKED: Unsupported action.'; })()";
    const result = await evaluate(debuggerHandler, expression);
    if (typeof result === "string" && /^(STALE|BLOCKED):/.test(result)) throw new Error(result);
    return result || "The page action completed.";
}
