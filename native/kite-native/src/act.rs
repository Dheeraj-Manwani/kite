//! The task agent's sidecar (was actScript.ts), started only for an approved task. It reads controls like the
//! guide's and can also act, through two channels only: UI Automation patterns (Invoke, Toggle, Select, Expand,
//! SetValue, Scroll, SetFocus) and keyboard input to the task's own window. There is no pointer code here at
//! all, so it can never move the pointer; a unit test enforces that.
use crate::uia::*;
use crate::win::{self, *};
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::sync::mpsc;
use std::time::{Duration, Instant};
use windows::core::{Interface, BSTR};
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::Accessibility::*;
use windows::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_RESTORE};

const INPUT_KEYUP: u32 = 0x0002;
const INPUT_UNICODE: u32 = 0x0004;
const INPUT_EXTENDED: u32 = 0x0001;

const TYPES: &[UIA_CONTROLTYPE_ID] = &[
    UIA_ButtonControlTypeId, UIA_SplitButtonControlTypeId, UIA_MenuItemControlTypeId, UIA_TabItemControlTypeId, UIA_HyperlinkControlTypeId,
    UIA_CheckBoxControlTypeId, UIA_RadioButtonControlTypeId, UIA_ComboBoxControlTypeId, UIA_EditControlTypeId, UIA_ListItemControlTypeId,
    UIA_TreeItemControlTypeId, UIA_TextControlTypeId, UIA_DocumentControlTypeId, UIA_SliderControlTypeId, UIA_SpinnerControlTypeId, UIA_DataItemControlTypeId,
];
const PROPS: &[UIA_PROPERTY_ID] = &[
    UIA_NamePropertyId, UIA_ControlTypePropertyId, UIA_BoundingRectanglePropertyId, UIA_AutomationIdPropertyId, UIA_IsEnabledPropertyId,
    UIA_HelpTextPropertyId, UIA_HasKeyboardFocusPropertyId, UIA_IsPasswordPropertyId, UIA_IsInvokePatternAvailablePropertyId,
    UIA_IsTogglePatternAvailablePropertyId, UIA_IsSelectionItemPatternAvailablePropertyId, UIA_IsExpandCollapsePatternAvailablePropertyId,
    UIA_IsValuePatternAvailablePropertyId, UIA_RuntimeIdPropertyId, UIA_IsScrollPatternAvailablePropertyId, UIA_IsTextPatternAvailablePropertyId,
    UIA_SelectionItemIsSelectedPropertyId, UIA_ExpandCollapseExpandCollapseStatePropertyId, UIA_ToggleToggleStatePropertyId,
    UIA_ValueValuePropertyId, UIA_ValueIsReadOnlyPropertyId,
];

fn num(req: &Value, key: &str, fallback: i64) -> i64 { req.get(key).and_then(Value::as_i64).unwrap_or(fallback) }
fn pattern<T: Interface>(e: &IUIAutomationElement, id: UIA_PATTERN_ID) -> Option<T> { unsafe { e.GetCurrentPatternAs::<T>(id) }.ok() }
fn flag(e: &IUIAutomationElement, id: UIA_PROPERTY_ID) -> bool { cached(e, id).as_bool() == Some(true) }
fn id_of(e: &IUIAutomationElement) -> String { cached(e, UIA_RuntimeIdPropertyId).as_ints().map(|i| join(&i)).unwrap_or_default() }
fn role_is(item: &Map<String, Value>, role: &str) -> bool { item["role"].as_str() == Some(role) }
fn name(item: &Map<String, Value>) -> &str { item["name"].as_str().unwrap_or("") }
fn selected(item: &Map<String, Value>) -> bool { item.get("selected").and_then(Value::as_bool) == Some(true) }
fn sleep(ms: u64) { std::thread::sleep(Duration::from_millis(ms)) }

/// Some apps run a click handler synchronously (a modal dialog keeps Invoke from returning). Don't wait on that:
/// false when the call is still running after 2.5 s.
struct Job(Box<dyn FnOnce() -> windows::core::Result<()>>);
unsafe impl Send for Job {} // UI Automation objects are free-threaded in the MTA.
fn soon(f: impl FnOnce() -> windows::core::Result<()> + 'static) -> Res<bool> {
    let job = Job(Box::new(f));
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || { let job = job; com_init(); let _ = tx.send((job.0)()); });
    match rx.recv_timeout(Duration::from_millis(2500)) { Ok(Ok(())) => Ok(true), Ok(Err(e)) => Err(e.into()), Err(_) => Ok(false) }
}

pub struct Act { uia: Uia, cache: Vec<IUIAutomationElement>, seq: i64, reselected: HashSet<String> }

impl Act {
    pub fn new() -> Res<Self> { Ok(Act { uia: Uia::new(TYPES)?, cache: Vec::new(), seq: 0, reselected: HashSet::new() }) }

    pub fn handle(&mut self, op: &str, req: &Value) -> Res<Value> {
        match op {
            "windows" => Ok(self.windows(num(req, "excludePid", 0))),
            "snapshot" => self.snapshot(num(req, "hwnd", 0), num(req, "pid", 0), num(req, "excludePid", 0), num(req, "limit", 400).max(0) as usize, req.get("query").and_then(Value::as_str)),
            "act" => self.act(num(req, "seq", -1), num(req, "ref", -1), req.get("action").and_then(Value::as_str).unwrap_or(""), req.get("text").and_then(Value::as_str), req.get("direction").and_then(Value::as_str)),
            "keys" => self.keys(win::hwnd(num(req, "hwnd", 0)), num(req, "pid", 0), num(req, "seq", -1), num(req, "focus", -1), req.get("items").and_then(Value::as_array)),
            "activate" => Ok(json!({ "active": self.activate(win::hwnd(num(req, "hwnd", 0)), num(req, "pid", 0))? })),
            _ => Err(Fail("EREQUEST")),
        }
    }

    /// Top-level app windows the task may target (read-only).
    fn windows(&self, exclude: i64) -> Value {
        let mut list = Vec::new();
        let fg = root(foreground());
        each_window(|h| {
            if !is_visible(h) { return true; }
            if style(h) & CAPTION != CAPTION || ex_style(h) & 0x80 != 0 { return true; } // WS_EX_TOOLWINDOW
            let title = win::title(h);
            let pid = pid_of(h);
            if title.is_empty() || pid as i64 == exclude { return true; }
            let rect = self.uia.from_handle(h).ok().and_then(|e| unsafe { e.CurrentBoundingRectangle() }.ok()).map(rect_box).unwrap_or([0; 4]);
            list.push(json!({ "hwnd": handle(h), "title": clip(title, 200), "process": process_name(pid), "pid": pid, "rect": rect, "foreground": h == fg, "minimized": is_iconic(h) }));
            list.len() < 200
        });
        json!({ "windows": list })
    }

    /// The controls of one window, in tree order. None when the window went away.
    fn collect(&self, top: &IUIAutomationElement, layer: usize, filter: &IUIAutomationCondition, request: &IUIAutomationCacheRequest)
        -> Res<Option<(Vec<IUIAutomationElement>, Vec<Map<String, Value>>)>> {
        let found = match find_all(top, filter, request) { Ok(f) => f, Err(Fail("EGONE")) => return Ok(None), Err(e) => return Err(e) };
        let (mut elements, mut items) = (Vec::new(), Vec::new());
        for e in found { if let Some(item) = describe(&e, layer) { elements.push(e); items.push(item); } }
        Ok(Some((elements, items)))
    }

    /// `query` is the find action: off-screen controls count too, and only those whose names contain every word are kept.
    fn snapshot(&mut self, requested: i64, pid: i64, exclude: i64, limit: usize, query: Option<&str>) -> Res<Value> {
        let clock = Instant::now();
        // The task's window, or whichever window of the same app is in front (a dialog, a new document window).
        let fg = root(foreground());
        let mut target = win::hwnd(requested);
        if !fg.is_invalid() && pid != 0 && pid_of(fg) as i64 == pid { target = fg; }
        if !is_window(target) { return Err(Fail("ENOWINDOW")); }
        target = root(target);
        let owner = pid_of(target);
        if owner as i64 == exclude { return Err(Fail("EKITE")); }
        if pid != 0 && owner as i64 != pid { return Err(Fail("EOTHERAPP")); }
        let words: Option<Vec<String>> = query.filter(|q| !q.trim().is_empty())
            .map(|q| q.to_lowercase().split(' ').filter(|w| !w.is_empty()).map(String::from).collect());
        let filter = if words.is_some() { self.uia.interactive.clone() } else { self.uia.visible.clone() };
        let request = self.uia.cache(PROPS, true)?;
        let (mut found, mut items, mut layers_out) = (Vec::new(), Vec::new(), Vec::new());
        let mut window = None;
        for (layer, &h) in layers(target, owner).iter().enumerate() {
            let Ok(top) = self.uia.from_handle(h) else { continue };
            let title = clip(name_of(&top), 200);
            layers_out.push(json!({ "layer": layer, "title": title, "main": h == target }));
            if h == target {
                let rect = unsafe { top.CurrentBoundingRectangle() }.map(rect_box).unwrap_or([0; 4]);
                window = Some(json!({ "hwnd": handle(target), "title": title, "process": process_name(owner), "pid": owner, "rect": rect, "foreground": target == fg }));
            }
            let Some((mut lf, mut li)) = self.collect(&top, layer, &filter, &request)? else { continue };
            if h == target {
                let mut pages = visible_pages(&self.uia, target);
                // A tab loaded before anything asked for accessibility may have no tree at all, and keeps having none as it
                // navigates. Selecting it again builds one (seconds later) and also brings the browser to the front, so it
                // happens once per page (window and tab title), for an approved task.
                if let Some(tab) = li.iter().position(|i| role_is(i, "TabItem") && selected(i)) {
                    if pages.is_empty() && words.is_none() && class_of(target).starts_with("Chrome_WidgetWin")
                        && self.reselected.insert(format!("{}|{}", handle(target), name(&li[tab]))) {
                        if let Some(p) = pattern::<IUIAutomationSelectionItemPattern>(&lf[tab], UIA_SelectionItemPatternId) { let _ = unsafe { p.Select() }; }
                        for _ in 0..20 { if !pages.is_empty() { break; } sleep(150); pages = visible_pages(&self.uia, target); }
                    }
                }
                let collected: HashSet<String> = lf.iter().map(id_of).collect();
                if pages.iter().any(|p| !collected.contains(p)) {
                    (lf, li) = self.collect(&top, layer, &filter, &request)?.unwrap_or_default();
                }
                without_background_tabs(&mut lf, &mut li, &pages, &filter, &request);
            }
            if let Some(words) = &words {
                let keep: Vec<bool> = li.iter().map(|i| { let n = name(i).to_lowercase(); words.iter().all(|w| n.contains(w.as_str())) && !role_is(i, "Document") }).collect();
                let mut k = keep.iter(); lf.retain(|_| *k.next().unwrap());
                let mut k = keep.iter(); li.retain(|_| *k.next().unwrap());
            }
            found.extend(lf); items.extend(li);
        }
        let window = window.ok_or(Fail("ENOWINDOW"))?;
        let mut order: Vec<usize> = (0..items.len()).collect();
        if items.len() > limit {
            // Named or focused controls first; unnamed ones rarely help the model.
            let rank = |i: &Map<String, Value>| if i.contains_key("focused") { 0 } else if !name(i).is_empty() { 1 } else { 2 };
            order.sort_by_key(|&i| (rank(&items[i]), i));
            order.truncate(limit); order.sort();
        }
        self.cache = Vec::with_capacity(order.len()); self.seq += 1;
        let mut elements = Vec::with_capacity(order.len());
        let mut items: Vec<Option<Map<String, Value>>> = items.into_iter().map(Some).collect();
        for i in order {
            let mut item = items[i].take().unwrap_or_default();
            item.insert("ref".into(), self.cache.len().into());
            self.cache.push(found[i].clone());
            elements.push(Value::Object(item));
        }
        Ok(json!({ "seq": self.seq, "window": window, "layers": layers_out, "elements": elements, "ms": clock.elapsed().as_millis() as u64 }))
    }

    fn element(&self, seq: i64, reference: i64) -> Res<IUIAutomationElement> {
        if seq != self.seq || reference < 0 || reference as usize >= self.cache.len() { return Err(Fail("ESTALE")); }
        Ok(self.cache[reference as usize].clone())
    }

    fn act(&self, seq: i64, reference: i64, action: &str, text: Option<&str>, direction: Option<&str>) -> Res<Value> {
        let e = self.element(seq, reference)?;
        let mut finished = true;
        let via: &str;
        unsafe {
            match action {
                "click" => {
                    let kind = e.CurrentControlType()?;
                    let tree = kind == UIA_TreeItemControlTypeId;
                    // Win32 check boxes offer Invoke too (their default action); toggling says what happens.
                    let toggles = kind == UIA_CheckBoxControlTypeId && pattern::<IUIAutomationTogglePattern>(&e, UIA_TogglePatternId).is_some();
                    let invoke = if tree || toggles { None } else { pattern::<IUIAutomationInvokePattern>(&e, UIA_InvokePatternId) };
                    if let Some(p) = invoke { via = "invoke"; finished = soon(move || p.Invoke())?; }
                    else if let Some(p) = pattern::<IUIAutomationTogglePattern>(&e, UIA_TogglePatternId) { via = "toggle"; finished = soon(move || p.Toggle())?; }
                    else if let Some(p) = pattern::<IUIAutomationSelectionItemPattern>(&e, UIA_SelectionItemPatternId) {
                        finished = soon(move || p.Select())?;
                        // A tree node is opened as well as selected, the usual intent when navigating folders.
                        let expand = if tree && finished { pattern::<IUIAutomationExpandCollapsePattern>(&e, UIA_ExpandCollapsePatternId) } else { None };
                        match expand {
                            Some(x) if x.CurrentExpandCollapseState().ok() == Some(ExpandCollapseState_Collapsed) => { via = "select+expand"; finished = soon(move || x.Expand())?; }
                            _ => via = "select",
                        }
                    }
                    else if let Some(p) = pattern::<IUIAutomationExpandCollapsePattern>(&e, UIA_ExpandCollapsePatternId) {
                        via = "expand";
                        finished = soon(move || if p.CurrentExpandCollapseState()? == ExpandCollapseState_Collapsed { p.Expand() } else { p.Collapse() })?;
                    }
                    else if e.CurrentIsKeyboardFocusable()?.as_bool() { e.SetFocus()?; via = "focus"; }
                    else { return Err(Fail("ENOPATTERN")); }
                }
                "focus" => { e.SetFocus()?; via = "focus"; }
                "selectall" => {
                    // Select a field's whole text through UI Automation; many edit controls ignore Ctrl+A.
                    let p = pattern::<IUIAutomationTextPattern>(&e, UIA_TextPatternId).ok_or(Fail("ENOTEXT"))?;
                    e.SetFocus()?; p.DocumentRange()?.Select()?; via = "selectall";
                }
                "set" => {
                    let text = BSTR::from(text.ok_or(Fail("EREQUEST"))?);
                    let p = pattern::<IUIAutomationValuePattern>(&e, UIA_ValuePatternId).filter(|p| !p.CurrentIsReadOnly().map(|b| b.as_bool()).unwrap_or(true)).ok_or(Fail("ENOVALUE"))?;
                    if e.CurrentIsPassword()?.as_bool() { return Err(Fail("EPASSWORD")); }
                    via = "value"; finished = soon(move || p.SetValue(&text))?;
                }
                "scroll" => {
                    let walker = self.uia.auto.ControlViewWalker()?;
                    let mut current = Some(e.clone());
                    let mut scroll = None;
                    for _ in 0..10 {
                        let Some(c) = current.take() else { break };
                        if let Some(p) = pattern::<IUIAutomationScrollPattern>(&c, UIA_ScrollPatternId) { scroll = Some(p); break; }
                        current = walker.GetParentElement(&c).ok();
                    }
                    let scroll = scroll.ok_or(Fail("ENOSCROLL"))?;
                    let (mut h, mut v) = (ScrollAmount_NoAmount, ScrollAmount_NoAmount);
                    match direction { Some("up") => v = ScrollAmount_LargeDecrement, Some("down") => v = ScrollAmount_LargeIncrement,
                        Some("left") => h = ScrollAmount_LargeDecrement, Some("right") => h = ScrollAmount_LargeIncrement, _ => return Err(Fail("EREQUEST")) }
                    if (v != ScrollAmount_NoAmount && !scroll.CurrentVerticallyScrollable()?.as_bool()) || (h != ScrollAmount_NoAmount && !scroll.CurrentHorizontallyScrollable()?.as_bool()) {
                        return Err(Fail("ENOSCROLL"));
                    }
                    scroll.Scroll(h, v)?; via = "scroll";
                }
                _ => return Err(Fail("EREQUEST")),
            }
        }
        Ok(json!({ "via": via, "pending": !finished }))
    }

    fn active(pid: i64) -> bool { pid != 0 && pid_of(foreground()) as i64 == pid }
    /// Bring the task's window to the front so keyboard input reaches it and nothing else.
    fn activate(&self, h: HWND, pid: i64) -> Res<bool> {
        if !is_window(h) || pid_of(h) as i64 != pid { return Err(Fail("ENOWINDOW")); }
        if Self::active(pid) { return Ok(true); }
        if is_iconic(h) { unsafe { let _ = ShowWindow(h, SW_RESTORE); } }
        bring_to_front(h);
        for _ in 0..10 { if Self::active(pid) { break; } sleep(30); }
        if !Self::active(pid) {
            if let Ok(e) = self.uia.from_handle(h) { let _ = unsafe { e.SetFocus() }; }
            for _ in 0..10 { if Self::active(pid) { break; } sleep(30); }
        }
        Ok(Self::active(pid))
    }

    fn keys(&self, h: HWND, pid: i64, seq: i64, focus: i64, items: Option<&Vec<Value>>) -> Res<Value> {
        let items = items.filter(|i| !i.is_empty() && i.len() <= 30).ok_or(Fail("EREQUEST"))?;
        // Never type while the user holds a modifier: Ctrl+Win (push to talk) plus a letter is a different shortcut.
        if modifier_held() { return Err(Fail("EBUSY")); }
        if !self.activate(h, pid)? { return Err(Fail("EFOREGROUND")); }
        if focus >= 0 {
            unsafe { self.element(seq, focus)?.SetFocus()?; }
            sleep(60);
            if !Self::active(pid) { return Err(Fail("EFOREGROUND")); }
        }
        let send = |inputs: &[_]| if send_keys(inputs) == inputs.len() { Ok(()) } else { Err(Fail("EBLOCKED")) };
        let mut typed = 0usize;
        for item in items {
            let item = item.as_object().ok_or(Fail("EREQUEST"))?;
            // Re-check before every item: if the user switched apps, stop rather than type into the wrong window.
            if !Self::active(pid) { return Err(Fail("EFOREGROUND")); }
            if let Some(text) = item.get("text") {
                let text = text.as_str().filter(|t| !t.contains(['\r', '\n'])).ok_or(Fail("EREQUEST"))?;
                let mut inputs = Vec::new();
                for unit in text.encode_utf16() { inputs.push(key(0, unit, INPUT_UNICODE)); inputs.push(key(0, unit, INPUT_UNICODE | INPUT_KEYUP)); }
                for chunk in inputs.chunks(64) {
                    if !Self::active(pid) { return Err(Fail("EFOREGROUND")); }
                    send(chunk)?; sleep(8);
                }
                typed += text.encode_utf16().count();
                continue;
            }
            let vk = item.get("vk").and_then(Value::as_i64).unwrap_or(0);
            let times = item.get("times").and_then(Value::as_i64).unwrap_or(1).clamp(1, 10);
            if vk <= 0 || vk > 0xFE || vk == 0x5B || vk == 0x5C { return Err(Fail("EREQUEST")); }
            let mut mods = Vec::new();
            if let Some(list) = item.get("mods").and_then(Value::as_array) {
                for m in list { let m = m.as_i64().unwrap_or(0); if m != 0x10 && m != 0x11 && m != 0x12 { return Err(Fail("EREQUEST")); } mods.push(m as u16); }
            }
            let vk = vk as u16;
            let extended = if (0x21..=0x28).contains(&vk) || vk == 0x2D || vk == 0x2E { INPUT_EXTENDED } else { 0 };
            let mut inputs = Vec::new();
            for _ in 0..times {
                for &m in &mods { inputs.push(key(m, 0, 0)); }
                inputs.push(key(vk, 0, extended));
                inputs.push(key(vk, 0, extended | INPUT_KEYUP));
                for &m in mods.iter().rev() { inputs.push(key(m, 0, INPUT_KEYUP)); }
            }
            send(&inputs)?; sleep(40);
        }
        Ok(json!({ "typed": typed }))
    }
}

fn describe(e: &IUIAutomationElement, layer: usize) -> Option<Map<String, Value>> {
    let mut item = describe_base(e, layer)?;
    let password = flag(e, UIA_IsPasswordPropertyId);
    if password { item.insert("password".into(), true.into()); }
    if flag(e, UIA_HasKeyboardFocusPropertyId) { item.insert("focused".into(), true.into()); }
    if let Some(s) = cached(e, UIA_SelectionItemIsSelectedPropertyId).as_bool() { item.insert("selected".into(), s.into()); }
    if let Some(s) = cached(e, UIA_ExpandCollapseExpandCollapseStatePropertyId).as_int() {
        if s != ExpandCollapseState_LeafNode.0 { item.insert("expanded".into(), (s != ExpandCollapseState_Collapsed.0).into()); }
    }
    if let Some(t) = cached(e, UIA_ToggleToggleStatePropertyId).as_int() { item.insert("toggled".into(), (t == ToggleState_On.0).into()); }
    // Never read a password field's contents.
    if !password {
        match cached(e, UIA_ValueValuePropertyId).as_string().filter(|v| !v.is_empty()) {
            Some(v) => { item.insert("value".into(), clip(v, 400).into()); }
            // Multi-line fields and documents expose their text through TextPattern instead (read only).
            None if flag(e, UIA_IsTextPatternAvailablePropertyId) => {
                let text = pattern::<IUIAutomationTextPattern>(e, UIA_TextPatternId)
                    .and_then(|p| unsafe { p.DocumentRange().and_then(|r| r.GetText(400)) }.ok()).map(|b| text(&b)).unwrap_or_default();
                if !text.is_empty() { item.insert("value".into(), text.into()); }
            }
            None => {}
        }
    }
    if flag(e, UIA_ValueIsReadOnlyPropertyId) { item.insert("readOnly".into(), true.into()); }
    let mut patterns = Vec::new();
    for (id, label) in [(UIA_IsInvokePatternAvailablePropertyId, "invoke"), (UIA_IsTogglePatternAvailablePropertyId, "toggle"),
        (UIA_IsSelectionItemPatternAvailablePropertyId, "select"), (UIA_IsExpandCollapsePatternAvailablePropertyId, "expand"),
        (UIA_IsValuePatternAvailablePropertyId, "value"), (UIA_IsScrollPatternAvailablePropertyId, "scroll"), (UIA_IsTextPatternAvailablePropertyId, "text")] {
        if flag(e, id) { patterns.push(label); }
    }
    item.insert("patterns".into(), json!(patterns));
    Some(item)
}

/// Chromium browsers (Edge, Chrome) show the visible tab in a child Chrome_RenderWidgetHostHWND. Asking it for its page
/// can build the page's tree, so the caller looks again when a page returned here is missing from what it collected.
/// Returns the runtime ids of the visible pages; empty when the page has no tree (see the re-select in snapshot).
fn visible_pages(uia: &Uia, window: HWND) -> Vec<String> {
    let mut hosts = Vec::new();
    each_child(window, |c| { if is_visible(c) && class_of(c) == "Chrome_RenderWidgetHostHWND" { hosts.push(c); } true });
    hosts.into_iter().filter_map(|host| {
        let e = uia.from_handle(host).ok()?;
        let page = unsafe { e.FindFirst(TreeScope_Subtree, &uia.document) }.ok()?;
        runtime_id(&page)
    }).collect()
}

/// Browsers keep the page of every tab shown so far in the window's tree, oldest first, so the visible page can come
/// after hundreds of controls from tabs the user can't see. Drop a page whose name matches a tab in the tab strip
/// unless it is the visible page (by runtime id, else the selected tab), with everything inside it. Frames inside the
/// visible page and the browser's own popups don't match tab names, so they stay.
fn without_background_tabs(found: &mut Vec<IUIAutomationElement>, items: &mut Vec<Map<String, Value>>, pages: &[String],
    filter: &IUIAutomationCondition, request: &IUIAutomationCacheRequest) {
    let mut tabs = Vec::new();
    let mut chosen: Option<String> = None;
    for i in items.iter().filter(|i| role_is(i, "TabItem")) {
        tabs.push(name(i).to_string());
        if selected(i) { chosen = Some(name(i).to_string()); }
    }
    if tabs.len() < 2 { return; }
    let mut drop = HashSet::new();
    for (i, item) in items.iter().enumerate() {
        if !role_is(item, "Document") { continue; }
        let title = name(item).trim();
        let id = id_of(&found[i]);
        if title.is_empty() || drop.contains(&id) { continue; }
        let visible = if !pages.is_empty() { pages.contains(&id) } else { chosen.as_deref().is_some_and(|s| s.starts_with(title)) };
        if visible || !tabs.iter().any(|t| t.starts_with(title)) { continue; }
        drop.insert(id);
        if let Ok(inside) = find_all(&found[i], filter, request) { for e in inside { drop.insert(id_of(&e)); } }
    }
    if drop.is_empty() { return; }
    let keep: Vec<bool> = found.iter().map(|e| !drop.contains(&id_of(e))).collect();
    let mut k = keep.iter(); found.retain(|_| *k.next().unwrap());
    let mut k = keep.iter(); items.retain(|_| *k.next().unwrap());
}
