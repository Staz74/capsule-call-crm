import test from 'node:test';
import assert from 'node:assert/strict';
import recurrence from '../src/task-recurrence.js';
import {readFileSync} from 'node:fs';
import {Script} from 'node:vm';

const day='2026-12-18', today='2026-12-21';
const listen=`auto:listen:9:${day}:1`, coach=`auto:coach:9:${day}:1`, report=`auto:dailyReport:${day}`;
const fixture=()=>({
  tasks:[{id:listen,status:'À faire',employee:'Test'},{id:coach,status:'En cours',employee:'Test'},{id:report,status:'À faire'}],
  taskHistory:[
    {taskId:listen,completedAt:day+'T12:00:00Z',details:{quality:{id:1},coaching:{id:2}}},
    {taskId:coach,completedAt:day+'T12:00:00Z',details:{employee:'Test'}},
    {taskId:report,completedAt:day+'T12:00:00Z'}],
  qualityHistory:[{id:1}],coachingHistory:[{id:2,employee:'Test',date:day}],reports:[{id:3,date:day,kind:'Rapport journalier'}]
});

test('réconcilie les tâches automatiques anciennes avec leurs preuves, sans doublon',()=>{
  const data=fixture(), original=structuredClone(data);
  const result=recurrence.reconcileDailyCompletions(data,today);
  assert.equal(result.changed,true);
  assert.deepEqual(result.tasks.map(x=>x.status),['Terminée','Terminée','Terminée']);
  assert.deepEqual(data,original);
  assert.equal(recurrence.reconcileDailyCompletions({...data,tasks:result.tasks},today).changed,false);
});

test('ne clôture ni une tâche sans preuve, ni une tâche rouverte, ni une tâche du jour',()=>{
  const data=fixture();data.qualityHistory=[];data.tasks[1].reopenedAt=today+'T10:00:00Z';data.reports=[];
  assert.equal(recurrence.reconcileDailyCompletions(data,today).changed,false);
  assert.equal(recurrence.reconcileDailyCompletions(fixture(),day).changed,false);
});

test('ne clôture pas une tâche manuelle ni un autre créneau de coaching',()=>{
  const data=fixture();data.tasks[0].id='manual:1';data.tasks[1].id=`auto:coach:9:${day}:2`;
  data.taskHistory[1].taskId=data.tasks[1].id;
  assert.deepEqual(recurrence.reconcileDailyCompletions(data,today).tasks.map(x=>x.status),['À faire','En cours','Terminée']);
});

test('la planification serveur reste raccordée après l’installation des règles de rôle',()=>{
  const auth=readFileSync(new URL('../src/auth.js',import.meta.url),'utf8');
  const schedules=readFileSync(new URL('../src/synthesis.js',import.meta.url),'utf8');
  assert.match(auth,/window\.ensureMandatoryTasks=generateDailyTasks;\s*window\.ccAttachDailySchedules\?\.\(\)/);
  assert.match(schedules,/window\.ccDailySchedulesServer=true/);
  assert.match(schedules,/window\.crmRefreshScheduleTasks/);
  assert.match(auth,/window\.crmRefreshScheduleTasks = async/);
});

test('les scripts intégrés restent syntaxiquement valides',()=>{
  const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
  for(const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)){
    if(/\bsrc\s*=|application\/json/i.test(match[1])||!match[2].trim())continue;
    new Script(match[2]);
  }
});
