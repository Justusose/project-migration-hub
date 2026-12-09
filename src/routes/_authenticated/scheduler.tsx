import { createFileRoute } from '@tanstack/react-router';
import { AppShell } from '@/components/app-shell';
import { SchedulerPanel } from '@/components/scheduler-panel';
export const Route=createFileRoute('/_authenticated/scheduler')({head:()=>({meta:[{title:'Scheduled posts & communications · Selliboo'},{name:'description',content:'Approve, schedule, pause and monitor social posts and eligible customer communications.'},{property:'og:title',content:'Scheduled posts & communications · Selliboo'},{property:'og:description',content:'Manage your scheduled social publishing and approved customer communications.'},{property:'og:type',content:'website'},{name:'twitter:card',content:'summary'}]}),component:()=> <AppShell title="Scheduler"><SchedulerPanel create/></AppShell>});
