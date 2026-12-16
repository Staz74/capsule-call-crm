import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const window={};
runInNewContext(readFileSync(new URL('../src/recruitment-v2-view.js',import.meta.url),'utf8'),{window,Date,Intl,Map,Math,Number,String,Array,Object});
const day=new Date().toISOString().slice(0,10);
const ctx=()=>({
  esc:v=>String(v??'').replaceAll('<','&lt;'),
  candidates:[{id:'a',first_name:'Alex',last_name:'Démo',status:'preselected',source_platform:'A',job_title:'Setter'},{id:'b',first_name:'Lou',status:'retained',source_platform:'B',job_title:'Closer'}],
  campaigns:[{id:'c',platform:'A',job_title:'Setter',status:'active'}],
  intakes:[{intake_date:day,platform:'B',job_title:'Closer',applications_received:7}],
  snapshots:[{campaign_id:'c',observed_at:day,delta:3}],
  metrics:[{campaign_id:'c',cohort_date:day,source_platform:'A',job_title:'Setter',metric_key:'preselected',value:2}],
  interviews:[{id:'i',candidate_id:'a',status:'scheduled',starts_at:day+'T12:00:00Z',duration_minutes:45}],
  activities:[],tasks:[],filter:{period:'all',source:'',job:'',status:''},
  statusNames:{preselected:'Présélectionné',retained:'Retenu'},statusColors:{},
  activeCalendarView:'week',anchor:new Date(day+'T12:00:00Z'),zone:'UTC',
  timeApi:()=>({dateInZone:d=>new Date(d).toISOString().slice(0,10)}),
  dateTime:v=>String(v),dateLabel:v=>String(v||'—'),dateInPeriod:()=>true,
  commonFilters:()=>'',sourceSummary:()=>'',campaignDetail:c=>`<article>${c.id}</article>`,
  announcementFilter:'all',canEdit:()=>true,calendarInterviewRow:()=>'',calendarActivityRow:()=>'',googleConnection:{status:'disconnected'}
});

test('overview respects source and job and does not turn missing cohorts into zero',()=>{
  const c=ctx();c.filter.source='A';c.filter.job='Setter';
  const html=window.ccRecruitmentV2View(c).overview();
  assert.match(html,/Candidatures reçues[\s\S]*?<strong>3<\/strong>/);
  assert.match(html,/Présélectionnées[\s\S]*?<strong>2<\/strong>/);
  assert.match(html,/Profils retenus[\s\S]*?<strong>—<\/strong>/);
  assert.doesNotMatch(html,/Lou/);
});
test('candidate statuses and announcement filters retain their actions',()=>{
  const c=ctx();c.filter.status='retained';
  const view=window.ccRecruitmentV2View(c);
  assert.match(view.candidateList(),/data-rec-action="view" data-id="b"/);
  assert.doesNotMatch(view.candidateList(),/data-id="a"/);
  assert.match(view.announcements(),/<article>c<\/article>/);
  c.announcementFilter='inactive';
  assert.doesNotMatch(window.ccRecruitmentV2View(c).announcements(),/<article>c<\/article>/);
});
test('calendar supports day, week and month with independent Google error',()=>{
  const c=ctx();c.googleError='État Google indisponible';
  for(const [view,count] of [['day',1],['week',7],['month',42]]){
    c.activeCalendarView=view;
    const html=window.ccRecruitmentV2View(c).calendar();
    assert.equal((html.match(/class="rec-v2-time-column"|class="rec-v2-day"/g)||[]).length,count);
    assert.match(html,/État Google indisponible/);
    assert.match(html,/data-rec-calendar-reload/);
  }
});
test('connected calendar keeps reconnect action and negative adjustments do not produce a misleading donut',()=>{
  const c=ctx();c.googleConnection={status:'connected'};
  c.intakes[0].applications_received=-8;
  const view=window.ccRecruitmentV2View(c);
  assert.match(view.calendar(),/Reconnecter Google Calendar/);
  assert.doesNotMatch(view.overview(),/class="rec-v2-donut"/);
});
test('the existing announcement counter form is routed to its authenticated update handler',()=>{
  const source=readFileSync(new URL('../src/recruitment.js',import.meta.url),'utf8');
  assert.match(source,/data-rec-counter-form/);
  assert.match(source,/f\.matches\("\[data-rec-counter-form\]"\)\?campaignCounterForm:handlers\[f\.id\]/);
  assert.match(source,/crm_recruitment_record_application_total/);
});
