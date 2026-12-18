import { performance } from 'node:perf_hooks';
import { analyzeAppointments, appointmentMetrics, filterAppointments } from '../src/brokerlink-analytics.mjs';

// Local deterministic data only. Measures analytics, not a browser or database load test.
const statuses = ['effectue_signe','effectue_non_signe','non_argumente','lapin','deplace','pending'];
const clock = {day:'2026-12-18', time:'12:00'};
for (const people of [10,30,50,100]) {
  const rows = [];
  for (let person=0; person<people; person++) for (let year=2024; year<=2026; year++)
    for (let i=0; i<120; i++) rows.push({
      id:rows.length, caller_id:person, appointment_date:year+'-'+String(1+Math.floor(i/10)).padStart(2,'0')+'-'+String(1+i%10).padStart(2,'0'),
      status_value:statuses[(i+person)%statuses.length], feedback_received:i%3!==0
    });
  const times = [];
  for (let run=0; run<6; run++) {
    const start = performance.now();
    analyzeAppointments(rows); appointmentMetrics(rows,clock); filterAppointments(rows,{});
    if (run) times.push(performance.now()-start);
  }
  times.sort((a,b)=>a-b);
  console.log(JSON.stringify({people,years:3,rows:rows.length,medianMs:+times[2].toFixed(1),maxMs:+times[4].toFixed(1)}));
}
