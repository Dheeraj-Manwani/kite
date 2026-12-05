//! UI Automation plumbing shared by the guide and task sidecars, plus the guide's snapshot (was uiaScript.ts).
//! This module only reads: names, roles, rectangles and navigation state. Acting lives in act.rs, which the
//! guide sidecar never dispatches to.
use crate::win::{self, *};
use serde_json::{json, Map, Value};
use std::time::Instant;
use windows::core::HRESULT;
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::System::Com::*;
use windows::Win32::System::Ole::*;
use windows::Win32::System::Variant::*;
use windows::Win32::UI::Accessibility::*;

/// A reply error code (`E` + capitals), as Kite's LineClient expects.
#[derive(Debug, Clone, Copy)]
pub struct Fail(pub &'static str);
impl From<windows::core::Error> for Fail { fn from(e: windows::core::Error) -> Self { Fail(code(e.code())) } }
pub fn code(hr: HRESULT) -> &'static str {
    match hr.0 as u32 {
        UIA_E_ELEMENTNOTAVAILABLE | 0x8001_0108 /* RPC_E_DISCONNECTED */ | 0x8007_06BA /* RPC_S_SERVER_UNAVAILABLE */ => "EGONE",
        UIA_E_TIMEOUT => "ETIMEOUT",
        _ => "EUIA",
    }
}
pub type Res<T> = Result<T, Fail>;

pub const GUIDE_TYPES: &[UIA_CONTROLTYPE_ID] = &[
    UIA_ButtonControlTypeId, UIA_SplitButtonControlTypeId, UIA_MenuItemControlTypeId, UIA_TabItemControlTypeId, UIA_HyperlinkControlTypeId,
    UIA_CheckBoxControlTypeId, UIA_RadioButtonControlTypeId, UIA_ComboBoxControlTypeId, UIA_EditControlTypeId, UIA_ListItemControlTypeId,
    UIA_TreeItemControlTypeId, UIA_TextControlTypeId, UIA_DocumentControlTypeId, UIA_SliderControlTypeId, UIA_SpinnerControlTypeId,
];

/// One UI Automation client per sidecar process, on its (MTA) main thread.
pub struct Uia {
    pub auto: IUIAutomation,
    /// Any of the interactive control types.
    pub interactive: IUIAutomationCondition,
    /// Interactive and on screen.
    pub visible: IUIAutomationCondition,
    pub document: IUIAutomationCondition,
}

pub fn com_init() { unsafe { let _ = CoInitializeEx(None, COINIT_MULTITHREADED); } }

impl Uia {
    pub fn new(types: &[UIA_CONTROLTYPE_ID]) -> Res<Self> {
        unsafe {
            let auto: IUIAutomation = CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)?;
            let mut any = Vec::new();
            for t in types { any.push(Some(auto.CreatePropertyCondition(UIA_ControlTypePropertyId, &Var::int(t.0).0)?)); }
            let interactive = auto.CreateOrConditionFromNativeArray(&any)?;
            let onscreen = auto.CreatePropertyCondition(UIA_IsOffscreenPropertyId, &Var::bool(false).0)?;
            let visible = auto.CreateAndCondition(&onscreen, &interactive)?;
            let document = auto.CreatePropertyCondition(UIA_ControlTypePropertyId, &Var::int(UIA_DocumentControlTypeId.0).0)?;
            Ok(Uia { auto, interactive, visible, document })
        }
    }
    /// A cache request for `props`; `live` keeps references to the elements (needed to act on them later).
    pub fn cache(&self, props: &[UIA_PROPERTY_ID], live: bool) -> Res<IUIAutomationCacheRequest> {
        unsafe {
            let request = self.auto.CreateCacheRequest()?;
            if !live { request.SetAutomationElementMode(AutomationElementMode_None)?; }
            request.SetTreeScope(TreeScope_Element)?;
            for p in props { request.AddProperty(*p)?; }
            Ok(request)
        }
    }
    pub fn from_handle(&self, h: HWND) -> Res<IUIAutomationElement> { Ok(unsafe { self.auto.ElementFromHandle(h)? }) }
}

/// Matching descendants, in tree order, with `cache` filled in. The cache request's tree filter is the control view.
pub fn find_all(top: &IUIAutomationElement, condition: &IUIAutomationCondition, cache: &IUIAutomationCacheRequest) -> Res<Vec<IUIAutomationElement>> {
    unsafe {
        let found = top.FindAllBuildCache(TreeScope_Descendants, condition, cache)?;
        let n = found.Length()?;
        let mut out = Vec::with_capacity(n as usize);
        for i in 0..n { if let Ok(e) = found.GetElement(i) { out.push(e); } }
        Ok(out)
    }
}

/// A VARIANT that is cleared when dropped.
pub struct Var(pub VARIANT);
impl Drop for Var { fn drop(&mut self) { unsafe { let _ = VariantClear(&mut self.0); } } }
impl Var {
    pub fn int(v: i32) -> Var {
        let mut var = VARIANT::default();
        unsafe { (*var.Anonymous.Anonymous).vt = VT_I4; (*var.Anonymous.Anonymous).Anonymous.lVal = v; }
        Var(var)
    }
    pub fn bool(v: bool) -> Var {
        let mut var = VARIANT::default();
        unsafe { (*var.Anonymous.Anonymous).vt = VT_BOOL; (*var.Anonymous.Anonymous).Anonymous.boolVal = windows::Win32::Foundation::VARIANT_BOOL(if v { -1 } else { 0 }); }
        Var(var)
    }
    fn vt(&self) -> VARENUM { unsafe { self.0.Anonymous.Anonymous.vt } }
    pub fn as_bool(&self) -> Option<bool> { (self.vt() == VT_BOOL).then(|| unsafe { self.0.Anonymous.Anonymous.Anonymous.boolVal.0 != 0 }) }
    pub fn as_int(&self) -> Option<i32> { (self.vt() == VT_I4).then(|| unsafe { self.0.Anonymous.Anonymous.Anonymous.lVal }) }
    pub fn as_string(&self) -> Option<String> { (self.vt() == VT_BSTR).then(|| unsafe { text(&self.0.Anonymous.Anonymous.Anonymous.bstrVal) }) }
    pub fn as_ints(&self) -> Option<Vec<i32>> {
        (self.vt() == VARENUM(VT_ARRAY.0 | VT_I4.0)).then(|| unsafe { array_ints(self.0.Anonymous.Anonymous.Anonymous.parray) })
    }
}
/// A cached property, ignoring the default value: None when the element doesn't support it.
pub fn cached(e: &IUIAutomationElement, id: UIA_PROPERTY_ID) -> Var {
    Var(unsafe { e.GetCachedPropertyValueEx(id, true) }.unwrap_or_default())
}
pub unsafe fn array_ints(sa: *const SAFEARRAY) -> Vec<i32> {
    if sa.is_null() { return Vec::new(); }
    let lo = SafeArrayGetLBound(sa, 1).unwrap_or(0);
    let hi = SafeArrayGetUBound(sa, 1).unwrap_or(-1);
    let mut data = std::ptr::null_mut();
    if SafeArrayAccessData(sa, &mut data).is_err() || data.is_null() { return Vec::new(); }
    let ints = std::slice::from_raw_parts(data as *const i32, (hi - lo + 1).max(0) as usize).to_vec();
    let _ = SafeArrayUnaccessData(sa);
    ints
}
/// An element's runtime id as "a.b.c" (current, not cached).
pub fn runtime_id(e: &IUIAutomationElement) -> Option<String> {
    unsafe {
        let sa = e.GetRuntimeId().ok()?;
        let ints = array_ints(sa);
        let _ = SafeArrayDestroy(sa);
        Some(join(&ints))
    }
}
pub fn join(ints: &[i32]) -> String { ints.iter().map(|i| i.to_string()).collect::<Vec<_>>().join(".") }

/// [x, y, width, height] in physical pixels.
pub fn rect_box(r: RECT) -> [i32; 4] { [r.left, r.top, r.right - r.left, r.bottom - r.top] }
pub fn clip(s: String, max: usize) -> String { if s.chars().count() > max { s.chars().take(max).collect() } else { s } }
pub fn role(id: UIA_CONTROLTYPE_ID) -> &'static str {
    const NAMES: [&str; 41] = ["Button", "Calendar", "CheckBox", "ComboBox", "Edit", "Hyperlink", "Image", "ListItem", "List", "Menu", "MenuBar",
        "MenuItem", "ProgressBar", "RadioButton", "ScrollBar", "Slider", "Spinner", "StatusBar", "Tab", "TabItem", "Text", "ToolBar", "ToolTip",
        "Tree", "TreeItem", "Custom", "Group", "Thumb", "DataGrid", "DataItem", "Document", "SplitButton", "Window", "Pane", "Header", "HeaderItem",
        "Table", "TitleBar", "Separator", "SemanticZoom", "AppBar"];
    NAMES.get((id.0 - 50000) as usize).copied().unwrap_or("Custom")
}
pub fn text(b: &windows::core::BSTR) -> String { String::from_utf16_lossy(b) }
pub fn name_of(e: &IUIAutomationElement) -> String { unsafe { e.CurrentName() }.map(|b| text(&b)).unwrap_or_default() }

/// Common fields of one control from its cache; None when it has no usable rectangle.
pub fn describe_base(e: &IUIAutomationElement, layer: usize) -> Option<Map<String, Value>> {
    unsafe {
        let rect = rect_box(e.CachedBoundingRectangle().ok()?);
        if rect[2] < 2 || rect[3] < 2 { return None; }
        let text = |b: windows::core::Result<windows::core::BSTR>, max| clip(b.map(|b| text(&b)).unwrap_or_default(), max);
        let mut item = Map::new();
        item.insert("name".into(), text(e.CachedName(), 200).into());
        item.insert("role".into(), role(e.CachedControlType().unwrap_or_default()).into());
        item.insert("automationId".into(), text(e.CachedAutomationId(), 100).into());
        item.insert("help".into(), text(e.CachedHelpText(), 200).into());
        item.insert("enabled".into(), e.CachedIsEnabled().map(|b| b.as_bool()).unwrap_or(false).into());
        item.insert("layer".into(), layer.into());
        item.insert("rect".into(), json!(rect));
        Some(item)
    }
}

/// Interactive controls of the foreground window (or `requested`) and its popups.
pub fn guide_snapshot(uia: &Uia, exclude: i64, limit: usize, requested: i64) -> Res<Value> {
    let clock = Instant::now();
    let mut target = if requested != 0 { win::hwnd(requested) } else { foreground() };
    if !is_window(target) { return Err(Fail("ENOWINDOW")); }
    target = root(target);
    let pid = pid_of(target);
    if pid as i64 == exclude { return Err(Fail("EKITE")); }
    let cache = uia.cache(&[UIA_NamePropertyId, UIA_ControlTypePropertyId, UIA_BoundingRectanglePropertyId, UIA_AutomationIdPropertyId,
        UIA_IsEnabledPropertyId, UIA_HelpTextPropertyId, UIA_SelectionItemIsSelectedPropertyId, UIA_ExpandCollapseExpandCollapseStatePropertyId], false)?;
    let mut elements: Vec<Map<String, Value>> = Vec::new();
    let mut window = None;
    for (layer, &h) in layers(target, pid).iter().enumerate() {
        let Ok(top) = uia.from_handle(h) else { continue };
        if h == target {
            let rect = unsafe { top.CurrentBoundingRectangle() }.map(rect_box).unwrap_or([0; 4]);
            window = Some(json!({ "title": clip(name_of(&top), 200), "process": process_name(pid), "pid": pid, "rect": rect }));
        }
        let found = match find_all(&top, &uia.visible, &cache) { Ok(f) => f, Err(Fail("EGONE")) => continue, Err(e) => return Err(e) };
        for e in found {
            let Some(mut item) = describe_base(&e, layer) else { continue };
            if let Some(selected) = cached(&e, UIA_SelectionItemIsSelectedPropertyId).as_bool() { item.insert("selected".into(), selected.into()); }
            if let Some(state) = cached(&e, UIA_ExpandCollapseExpandCollapseStatePropertyId).as_int() {
                item.insert("expanded".into(), (state == ExpandCollapseState_Expanded.0 || state == ExpandCollapseState_PartiallyExpanded.0).into());
            }
            elements.push(item);
        }
    }
    let window = window.ok_or(Fail("ENOWINDOW"))?;
    if elements.len() > limit {
        // Keep named controls first; unnamed ones only help verify vision boxes.
        let (mut named, unnamed): (Vec<_>, Vec<_>) = elements.into_iter().partition(|e| e["name"].as_str().is_some_and(|s| !s.is_empty()));
        named.extend(unnamed);
        named.truncate(limit);
        elements = named;
    }
    Ok(json!({ "window": window, "elements": elements, "ms": clock.elapsed().as_millis() as u64 }))
}

