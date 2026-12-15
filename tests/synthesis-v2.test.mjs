import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync,existsSync} from "node:fs";
import {runInNewContext} from "node:vm";

const read = name => readFileSync(new URL("../"+name,import.meta.url),"utf8");
const moduleSource=read("src/formation-agenda.js");
const css=read("src/synthesis-v2.css");
const start=moduleSource.indexOf("  const synthesisIcons =");
const end=moduleSource.indexOf("  function agendaItems()",start);
const renderSource=moduleSource.slice(start,end);

function setup() {
  const nodes={ccSynthesisStats:{},ccThemeGroups:{},ccPreparedCount:{},ccPreparedTrainingList:{}};
  const groups=[{id:"theme-a",title:"Thème <test>",priority:"high",suggested:true,
    employeeIds:["1","2"],items:[{},{},{}],subcategories:[{}]}];
  const selectedByTheme={"theme-a":["1"]};
  let dialog;
  const context={
    $:id=>nodes[id],themeGroups:()=>groups,selectedByTheme,
    state:()=>({trainingAgenda:[{status:"planned"},{status:"completed"}]}),
    ensureObservationArchiveBaseline:()=>{},pastObservationsMarkup:()=>"",
    subcategoryChips:()=>"",chips:()=>'<button data-theme-person>Participant</button>',
    agendaCard:()=>"",people:()=>[],
    esc:s=>String(s).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;"),
    openDialog:(title,body)=>{dialog={title,body};}
  };
  runInNewContext(renderSource+"\nthis.render=renderThemes;this.choose=openThemeSelection;",context);
  return {nodes,context,getDialog:()=>dialog};
}
test("synthesis V2 renders existing counts, priorities and selectable themes",()=>{
  const {nodes,context}=setup();context.render();
  assert.match(nodes.ccSynthesisStats.innerHTML,/1 prioritaires/);
  assert.match(nodes.ccSynthesisStats.innerHTML,/Téléphonistes concernés/);
  assert.equal(nodes.ccPreparedCount.textContent,"1 groupe(s)");
  assert.match(nodes.ccThemeGroups.innerHTML,/data-priority="high"/);
  assert.match(nodes.ccThemeGroups.innerHTML,/Thème &lt;test&gt;/);
  assert.match(nodes.ccThemeGroups.innerHTML,/1 sélectionné\(s\) sur 2/);
  assert.match(nodes.ccThemeGroups.innerHTML,/data-theme-select="theme-a"/);
  assert.match(nodes.ccThemeGroups.innerHTML,/data-theme-plan="theme-a"/);
});
test("participant picker opens for an existing theme without creating data",()=>{
  const {context,getDialog}=setup();context.choose("missing");assert.equal(getDialog(),undefined);
  context.choose("theme-a");assert.equal(getDialog().title,"Choisir les téléphonistes");
  assert.match(getDialog().body,/data-theme-selection="theme-a"/);
  assert.match(getDialog().body,/1 sélectionné\(s\)/);
});
test("synthesis styling is scoped and wired to the existing formation module",()=>{
  assert.match(moduleSource,/synthesis-v2\.css/);
  assert.match(moduleSource,/data-theme-select/);
  assert.match(css,/#screen-synthesis/);
  assert.match(css,/prefers-reduced-motion/);
  assert.ok(existsSync(new URL("../assets/rapports-meetings-hero.webp",import.meta.url)));
});
