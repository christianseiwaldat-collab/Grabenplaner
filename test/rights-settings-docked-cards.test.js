'use strict';

// The settings tab "Rechtemanagement" shows its areas as regular, full-width
// settings cards. Earlier the tab only spawned minimized floating windows,
// which persisted window geometry scattered across the page.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const repo=path.join(__dirname,'..'),enabled=process.env.GP_WINDOW_BROWSER_TEST==='1';
const html=fs.readFileSync(path.join(repo,'public/index.html'),'utf8');
const css=fs.readFileSync(path.join(repo,'public/rights-management-workspace.css'),'utf8');
const windows=require('../public/rights-settings-windows.js');
const areas=[
  {root:'permissionDefaultsWindow',opener:'openPermissionDefaultsWindowButton',id:'rights:defaults'},
  {root:'personnelFieldRightsWindow',opener:'openPersonnelFieldRightsWindowButton',id:'rights:personnel-fields'},
  {root:'mobileLeadershipWindow',opener:'openMobileLeadershipWindowButton',id:'rights:mobile-leadership'},
];
function elementHtml(id){const marker=html.indexOf(`id="${id}"`);assert.ok(marker>=0,`Actual ${id} markup exists`);
  const start=html.lastIndexOf('<',marker),tag=/^<([\w-]+)/.exec(html.slice(start))[1],tokens=new RegExp(`<\\/?${tag}\\b[^>]*>`,'g');tokens.lastIndex=start;let depth=0;
  for(let match;(match=tokens.exec(html));){depth+=match[0].startsWith('</')?-1:1;if(!depth)return html.slice(start,tokens.lastIndex);}assert.fail(`Balanced ${id} markup`);}

test('every rights opener lives in the docking tab panel and the module exposes the docking helpers',()=>{
  const section=elementHtml('rightsSettings');
  assert.match(section,/class="settings-section rights-window-entry"/);
  for(const id of ['openRightsManagementButton',...areas.map(area=>area.opener)])assert.match(section,new RegExp(`id="${id}"`));
  assert.equal(typeof windows.dock,'function');assert.equal(typeof windows.dockHost,'function');
  assert.match(css,/#rightsSettings \.is-docked > :is\(\[data-rights-window-title\],\[data-rights-settings-window-title\]\) \{ display:none; \}/);
  assert.match(css,/#rightsSettings\.rights-window-entry\.active \{ display:grid; grid-template-columns:minmax\(0,1fr\)/);
});

async function browser(){const {chromium}=require(process.env.GP_BROWSER_TEST_MODULE||'playwright');return chromium.launch({headless:true,
  ...(process.env.GP_BROWSER_EXECUTABLE?{executablePath:process.env.GP_BROWSER_EXECUTABLE}:{}),args:['--no-first-run']});}

test('rights areas render as ordered, readable full-width cards and keep their inputs out of the page draft',
  {skip:!enabled,timeout:60000},async()=>{
    const instance=await browser();try{
      for(const role of ['developer','manager']){
        const page=await instance.newPage({viewport:{width:1280,height:900}}),errors=[];page.on('pageerror',error=>errors.push(error.message));
        await page.route('**/*',route=>route.abort());
        await page.setContent('<div class="app-shell"><main class="main-content"><section id="settingsView" class="view active">'+elementHtml('rightsSettings').replace('rights-window-entry"','rights-window-entry active"')
          +'</section></main></div>'+elementHtml('rightsManagementWindow')+areas.map(area=>elementHtml(area.root)).join('')+elementHtml('rightsEditorModal'));
        for(const file of ['styles.css','mobile-refinements.css','table-layout.css','gp-window.css','rights-management-workspace.css'])await page.addStyleTag({path:path.join(repo,'public',file)});
        for(const file of ['gp-window-preferences.js','gp-window.js','table-layout.js','rights-management-workspace.js','rights-settings-windows.js'])await page.addScriptTag({path:path.join(repo,'public',file)});
        await page.evaluate(({areas,role})=>{
          window.pageDraftEvents=0;for(const name of ['input','change'])document.getElementById('settingsView').addEventListener(name,()=>pageDraftEvents++);
          const preferences=GpWindow.createPreferences({actorKey:()=>'BEISPIEL:A',canUse:()=>true,read:async()=>({version:1,windows:{}}),write:async()=>{}});
          window.fixtureMain=RightsManagementWorkspace.mount({root:document.getElementById('rightsManagementWindow'),editor:document.getElementById('rightsEditorModal'),
            opener:document.getElementById('openRightsManagementButton'),key:()=>'BEISPIEL:A',identity:()=>'BEISPIEL:A',canUse:()=>true,active:()=>true,
            windowPreferences:preferences,storage:{getItem:()=>null,setItem:()=>{}},openProfile:()=>{}});
          window.fixtureWindows=RightsSettingsWindows.mount({windows:areas.map(area=>({id:area.id,root:document.getElementById(area.root),opener:document.getElementById(area.opener),
            canUse:()=>area.root!=='permissionDefaultsWindow'||role==='developer'})),key:()=>'BEISPIEL:A',active:()=>true,windowPreferences:preferences});
          fixtureMain.render({users:[{employeeNumber:'101',fullName:'Muster Anna',role:'manager',roleName:'Filialleitung',homeLocationId:'1',configured:true,active:true,manageable:true}],locations:[{id:'1',name:'Filiale Nord'}]});
        },{areas,role});
        // The tab entry still asks for "minimized" windows; docked cards ignore that geometry.
        await page.evaluate(async()=>{await fixtureMain.show({minimized:true});for(const id of ['rights:defaults','rights:personnel-fields','rights:mobile-leadership'])await fixtureWindows.show(id,{minimized:true});fixtureMain.sync();fixtureWindows.sync();});
        const cards=await page.$$eval('#rightsSettings > .rights-docked-card',nodes=>nodes.map(node=>({hidden:node.hidden,title:node.querySelector('h2').textContent,
          width:node.getBoundingClientRect().width,section:node.parentElement.getBoundingClientRect().width,expanded:node.querySelector('.settings-field-disclosure-summary').getAttribute('aria-expanded'),
          minimized:Boolean(node.querySelector('.is-minimized')),position:getComputedStyle(node.querySelector('.is-docked')).position})));
        assert.deepEqual(cards.map(card=>card.title),['Rechte der Teammitglieder','Standardrechte je Rolle und Position','Personalakt-Feldrechte','Mobile Leitungsansicht']);
        assert.deepEqual(cards.map(card=>card.hidden),[false,role!=='developer',false,false]);
        for(const card of cards.filter(card=>!card.hidden)){
          assert.equal(Math.round(card.width),Math.round(card.section));assert.equal(card.minimized,false);assert.equal(card.position,'static');
        }
        assert.deepEqual(cards.map(card=>card.expanded),['true','false','false','false']);
        assert.equal(await page.locator('#rightsUserList tbody tr[data-rights-user="101"]').isVisible(),true);
        assert.equal(await page.locator('[data-gp-window-edge]').count(),0);
        await page.fill('#rightsEmployeeSearch','zzz');
        assert.equal(await page.locator('#rightsUserList tbody tr[data-rights-user]').count(),0);
        assert.equal(await page.evaluate(()=>pageDraftEvents),0);
        await page.evaluate(()=>fixtureWindows.show('rights:mobile-leadership'));
        assert.equal(await page.locator('#mobileLeadershipWindowDockBody').isVisible(),true);
        assert.equal(await page.locator('#mobileLeadershipWindow [data-rights-settings-window-close]').isVisible(),false);
        assert.deepEqual(errors,[]);await page.close();
      }
    }finally{await instance.close();}
  });
