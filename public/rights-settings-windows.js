(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RightsSettingsWindows = api;
})(typeof window === 'object' ? window : this, function() {
  'use strict';
  // Inside the settings tab the rights areas are regular, full-width settings
  // cards (same disclosure pattern as the other tabs) instead of floating
  // viewport windows. The window markup is moved into the card unchanged.
  const DOCKED_CARDS = Object.freeze({
    rightsManagementWindow:{order:0, open:true, icon:'Team', title:'Rechte der Teammitglieder',
      text:'Zusatzrechte, Entzüge und Zugangsstatus je Teammitglied ansehen und bearbeiten.'},
    permissionDefaultsWindow:{order:1, icon:'Rolle', title:'Standardrechte je Rolle und Position',
      text:'Grundrechte festlegen, die für alle Zugänge einer App-Rolle oder Position gelten.'},
    personnelFieldRightsWindow:{order:2, icon:'Akt', title:'Personalakt-Feldrechte',
      text:'Festlegen, welche Personalakt-Felder Leitungsrollen sehen oder bearbeiten dürfen.'},
    mobileLeadershipWindow:{order:3, icon:'Mobil', title:'Mobile Leitungsansicht',
      text:'Standardnavigation im Mitarbeiterportal für Leitungsrollen vorgeben.'},
  });
  const docked = new WeakMap();
  function dockHost(opener) {return opener?.closest?.('.rights-window-entry') || null;}
  function dock(root, host) {
    if (!root || !host) return null;
    if (docked.has(root)) return docked.get(root);
    const doc = root.ownerDocument, meta = DOCKED_CARDS[root.id] || {order:99, icon:'', title:root.querySelector('header strong')?.textContent || '', text:''};
    const element = (tag, className, text) => {const node = doc.createElement(tag);if (className) node.className = className;if (text !== undefined) node.textContent = text;return node;};
    const card = element('section', 'settings-card settings-field-disclosure rights-docked-card');
    card.dataset.rightsDockOrder = String(meta.order);card.hidden = true;
    const summary = element('button', 'settings-field-disclosure-summary');summary.type = 'button';
    const bodyId = root.id + 'DockBody';summary.setAttribute('aria-controls', bodyId);
    const text = element('div');text.append(element('h2', '', meta.title), element('p', '', meta.text));
    const chevron = element('span', 'settings-field-disclosure-chevron', '›');chevron.setAttribute('aria-hidden', 'true');
    summary.append(element('div', 'card-icon', meta.icon), text, chevron);
    const body = element('div', 'settings-field-disclosure-body rights-docked-body');body.id = bodyId;
    root.classList.add('is-docked');root.hidden = false;body.append(root);card.append(summary, body);
    const expand = value => {summary.setAttribute('aria-expanded', String(value));body.hidden = !value;card.classList.toggle('open', value);};
    expand(meta.open === true);
    summary.addEventListener('click', () => expand(summary.getAttribute('aria-expanded') !== 'true'));
    // The cards keep their own save buttons; their inputs must not mark the
    // page-wide "Einstellungen speichern" draft as changed.
    for (const name of ['input', 'change']) card.addEventListener(name, event => event.stopPropagation());
    const next = [...host.querySelectorAll(':scope > .rights-docked-card')].find(node => Number(node.dataset.rightsDockOrder) > meta.order);
    host.insertBefore(card, next || null);
    const controller = {card, summary, expand, setVisible(value) {card.hidden = !value;},
      reveal(focusTarget) {
        card.hidden = false;expand(true);
        card.scrollIntoView?.({block:'nearest'});
        (focusTarget || summary).focus({preventScroll:true});
      }};
    docked.set(root, controller);
    return controller;
  }
  function mount(options) {
    const items = options.windows.filter(item => item.root && item.opener).map(item => ({...item, open:false, controller:null, activated:false, closing:false, restoreOnActivate:false, minimizeOnActivate:false}));
    for (const item of items) item.docked = dock(item.root, dockHost(item.opener));
    const listeners = [];
    let actor = '', epoch = 0, destroyed = false;
    const on = (target,name,callback) => {target.addEventListener(name,callback);listeners.push(() => target.removeEventListener(name,callback));};
    const key = () => String(options.key() || '');
    const allowed = item => !destroyed && Boolean(actor) && actor === key() && item.canUse();
    const active = item => allowed(item) && options.active();
    function forget(item) {
      item.open = false;item.activated=false;item.closing=false;item.controller?.destroy();item.controller = null;
      if(item.docked)item.docked.setVisible(false);else item.root.hidden = true;
      item.opener.setAttribute('aria-expanded','false');
    }
    function synchronize() {
      const next = key();
      if(next !== actor) {epoch++;items.forEach(forget);actor=next;}
      for(const item of items) if(!allowed(item)) forget(item);
    }
    function defaults(item) {
      if (item.initialGeometry) return item.initialGeometry();
      const win = item.root.ownerDocument.defaultView;
      const bounds = options.bounds?.() || win.GpWindow.viewportBounds(win.visualViewport || {width:win.innerWidth,height:win.innerHeight},options.scale?.() || 1);
      const width = Math.min(item.width || 1080,bounds.width), height = Math.min(item.height || 650,bounds.height);
      return {x:Math.max(0,Math.round((bounds.width-width)/2)),y:Math.min(70,Math.max(0,bounds.height-height)),width,height,minimized:false};
    }
    function attach(item) {
      if(item.controller) return;
      const win = item.root.ownerDocument.defaultView;
      item.controller = win.GpWindow.attach(item.root,{
        title:item.root.querySelector('[data-rights-settings-window-title]'),body:item.root.querySelector('[data-rights-settings-window-body]'),
        toggle:item.root.querySelector('[data-rights-settings-window-toggle]'),
        bounds:options.bounds,scale:options.scale,minWidth:300,minHeight:200,compactWidth:260,
        geometry:options.windowPreferences.value.windows[item.id] || defaults(item),canUse:() => active(item),
        change:geometry=>options.windowPreferences.change(item.id,geometry),
        closeTarget:()=>options.closeTarget?.() || (item.opener.getClientRects().length ? item.opener : item.opener.closest('.settings-card')?.querySelector('.settings-field-disclosure-summary')),
        onClose(){item.open=false;item.activated=false;item.root.hidden=true;item.opener.setAttribute('aria-expanded','false');},
      });
    }
    async function show(id,intent={}) {
      synchronize();const item=items.find(value=>value.id===id);
      if(!item||!active(item))return false;
      if(item.docked){
        item.open=true;item.opener.setAttribute('aria-expanded','true');item.docked.setVisible(true);
        if(intent.minimized!==true)item.docked.reveal(item.root.querySelector('input:not([disabled]),select:not([disabled])'));
        return true;
      }
      item.open=true;item.minimizeOnActivate=intent.minimized===true;item.restoreOnActivate=!item.minimizeOnActivate&&intent.restore!==false;const generation=epoch;
      await options.windowPreferences.activate();
      if(!allowed(item)||epoch!==generation||!item.open)return false;
      attach(item);
      if(!active(item)){item.controller.suspend();item.activated=false;return false;}
      item.controller.activate();item.activated=true;if(item.minimizeOnActivate)item.controller.minimize(true);else if(item.restoreOnActivate)item.controller.restore();item.restoreOnActivate=false;item.minimizeOnActivate=false;
      item.opener.setAttribute('aria-expanded','true');
      if(!item.controller.preferred.minimized)item.root.querySelector('input:not([disabled]),select:not([disabled]),summary')?.focus({preventScroll:true});
      return true;
    }
    async function requestClose(item) {
      if(item.docked||!item.open||!active(item)||item.closing)return;
      item.open=false;item.closing=true;
      try{await item.controller?.close();}finally{item.closing=false;}
    }
    const unsubscribe=options.windowPreferences.subscribe(value=>{
      for(const item of items)if(!item.docked&&allowed(item)&&value.windows[item.id])item.controller?.set(value.windows[item.id]);
    });
    for(const item of items){
      if(!item.docked)item.root.hidden=true;
      on(item.opener,'click',()=>void show(item.id));
      on(item.root.querySelector('[data-rights-settings-window-close]'),'click',()=>void requestClose(item));
      on(item.root,'keydown',event=>{
        if(item.docked||event.key!=='Escape'||event.defaultPrevented||!active(item)||item.root.classList.contains('is-moving')||item.root.classList.contains('is-resizing'))return;
        event.preventDefault();event.stopPropagation();void requestClose(item);
      });
    }
    return {show,sync(){synchronize();for(const item of items){
      if(item.docked){item.docked.setVisible(allowed(item));continue;}
      if(item.closing&&active(item))continue;
      if(item.open&&active(item)){
        if(item.controller&&!item.activated){item.controller.activate();item.activated=true;if(item.minimizeOnActivate)item.controller.minimize(true);else if(item.restoreOnActivate)item.controller.restore();item.restoreOnActivate=false;item.minimizeOnActivate=false;item.opener.setAttribute('aria-expanded','true');}
        if(item.activated&&!item.root.matches('.is-moving,.is-resizing'))item.controller?.refresh();
      }else{item.controller?.suspend();item.activated=false;item.root.hidden=true;}
    }},
      destroy(){destroyed=true;epoch++;unsubscribe();listeners.forEach(remove=>remove());items.forEach(forget);}};
  }
  return Object.freeze({mount,dock,dockHost});
});
