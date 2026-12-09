import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, History, Pause, Play, RefreshCw, X, Pencil, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { schedulerRequest } from '../lib/scheduler-client';
import { localInputToUtc, type SchedulerJob, type ScheduleInput } from '../lib/scheduler';

type Options={posts:Array<{id:string;label:string;targets:string[]}>;drafts:Array<{id:string;label:string;channel:string;customerId?:string}>};
type Jobs={jobs:SchedulerJob[];connected:boolean;heartbeat:Array<{id:string;last_seen_at:string}>};
export function SchedulerPanel({admin=false,create=false}:{admin?:boolean;create?:boolean}) {
 const qc=useQueryClient(); const endpoint=admin?'/api/admin/scheduler':'/api/scheduler';
 const query=useQuery({queryKey:['scheduler',admin],queryFn:()=>schedulerRequest<Jobs>(endpoint),refetchInterval:30000});
 const options=useQuery({queryKey:['scheduler-options'],queryFn:()=>schedulerRequest<Options>('/api/scheduler/options'),enabled:create});
 const [kind,setKind]=useState<ScheduleInput['kind']>('post'); const [source,setSource]=useState(''); const [platform,setPlatform]=useState<ScheduleInput['platform']>('facebook');
 const [timezone,setTimezone]=useState('Africa/Lagos'); const [time,setTime]=useState(''); const [template,setTemplate]=useState(''); const [language,setLanguage]=useState('en');
 const [editing,setEditing]=useState<SchedulerJob|null>(null); const [editTime,setEditTime]=useState('');
 const [evidence,setEvidence]=useState(''); const [history,setHistory]=useState<Array<{status:string;detail:string|null;created_at:string}>|null>(null);
 const mutate=useMutation({mutationFn:async({path,method,body}:{path:string;method:string;body?:unknown})=>schedulerRequest<{dispatchError?:string|null}>(path,method,body),onSuccess:result=>{if(result.dispatchError)toast.warning(result.dispatchError);else toast.success('Schedule updated');void qc.invalidateQueries({queryKey:['scheduler']});setEditing(null);},onError:error=>toast.error(error.message)});
 const action=(job:SchedulerJob,command:string)=>mutate.mutate({path:`${endpoint}/${job.id}`,method:'PATCH',body:{revision:job.revision,action:command}});
 const candidates=kind==='post'?options.data?.posts.map(p=>({id:p.id,label:p.label})):kind==='sync'?[{id:'social-content',label:'Connected social posts'}]:options.data?.drafts.map(d=>({id:d.id,label:d.label}));
 const selectedDraft=options.data?.drafts.find(d=>d.id===source);
 const schedule=()=>{try{mutate.mutate({path:'/api/scheduler',method:'POST',body:{kind,sourceId:source,platform,timezone,runAt:localInputToUtc(time,timezone),...(kind==='template_notification'?{templateName:template,templateLanguage:language}:{})}});}catch(error){toast.error(error instanceof Error?error.message:'Invalid time');}};
 return <section className="space-y-5 text-foreground">
  <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="flex items-center gap-2 text-lg font-semibold"><CalendarClock className="size-5"/>Scheduled execution</h2><Button variant="outline" onClick={()=>void query.refetch()}><RefreshCw/>Refresh</Button></div>
  {query.error && <p role="alert" className="text-destructive">{query.error.message}</p>}
  {query.data && <p className="text-sm text-muted-foreground">{query.data.connected?'Scheduling service connected':'Scheduling service disconnected'}</p>}
  {admin && <div className="flex flex-wrap gap-5 text-sm">{query.data?.heartbeat.map(h=><p key={h.id}>{h.id}: {new Date(h.last_seen_at).toLocaleString()}</p>)}{!query.data?.heartbeat.length && <p>No automatic execution heartbeat received yet.</p>}</div>}
  {create && <div className="space-y-4 border-y border-border py-5">
   <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
    <label className="space-y-1 text-sm">Job type<select aria-label="Job type" className="field" value={kind} onChange={e=>{setKind(e.target.value as ScheduleInput['kind']);setSource('');}}><option value="post">Social post</option><option value="follow_up">Approved follow-up</option><option value="reminder">Customer reminder</option><option value="template_notification">WhatsApp template notification</option><option value="sync">Social synchronization</option></select></label>
    <label className="space-y-1 text-sm">Saved item<select aria-label="Saved item" className="field" value={source} onChange={e=>setSource(e.target.value)}><option value="">Select saved item</option>{candidates?.map(c=><option key={c.id} value={c.id}>{c.label.slice(0,100)}</option>)}</select></label>
    <label className="space-y-1 text-sm">Channel<select aria-label="Channel" className="field" value={platform} onChange={e=>setPlatform(e.target.value as ScheduleInput['platform'])}><option value="facebook">Facebook</option><option value="instagram">Instagram</option><option value="whatsapp">WhatsApp</option></select></label>
    <label className="space-y-1 text-sm">Merchant timezone<Input aria-label="Merchant timezone" value={timezone} onChange={e=>setTimezone(e.target.value)}/></label>
    <label className="space-y-1 text-sm">Local execution time<Input type="datetime-local" aria-label="Local execution time" value={time} onChange={e=>setTime(e.target.value)}/></label>
    {kind==='template_notification' && <><label className="space-y-1 text-sm">Approved template name<Input value={template} onChange={e=>setTemplate(e.target.value)}/></label><label className="space-y-1 text-sm">Template language<Input value={language} onChange={e=>setLanguage(e.target.value)}/></label></>}
   </div>
   {kind!=='post' && kind!=='sync' && selectedDraft?.customerId && <div className="flex flex-wrap items-end gap-3"><label className="min-w-0 grow space-y-1 text-sm">Customer consent evidence<Input placeholder="When and where this customer opted in" value={evidence} onChange={e=>setEvidence(e.target.value)}/></label><Button variant="outline" disabled={mutate.isPending || evidence.trim().length<3} onClick={()=>mutate.mutate({path:'/api/scheduler/consent',method:'POST',body:{customerId:selectedDraft.customerId,platform,granted:true,evidence}})}><ShieldCheck/>Record consent</Button><Button variant="outline" disabled={mutate.isPending} onClick={()=>mutate.mutate({path:'/api/scheduler/consent',method:'POST',body:{customerId:selectedDraft.customerId,platform,granted:false,evidence:'Merchant revoked customer consent'}})}>Revoke consent</Button></div>}
   <Button onClick={schedule} disabled={!source || !time || mutate.isPending}><CalendarClock/>Approve and schedule</Button>
  </div>}
  {editing && <div className="flex flex-wrap items-end gap-3 border-y border-border py-4"><label className="space-y-1 text-sm">New execution time ({editing.timezone})<Input type="datetime-local" value={editTime} onChange={e=>setEditTime(e.target.value)}/></label><Button disabled={!editTime || mutate.isPending} onClick={()=>{try{mutate.mutate({path:`${endpoint}/${editing.id}`,method:'PATCH',body:{revision:editing.revision,action:'edit',runAt:localInputToUtc(editTime,editing.timezone)}});}catch(error){toast.error(error instanceof Error?error.message:'Invalid time');}}}>Save time</Button><Button variant="ghost" onClick={()=>setEditing(null)}><X/>Close</Button></div>}
  <div className="overflow-x-auto"><table><thead><tr>{admin && <th>Workspace</th>}<th>Job</th><th>Execution time</th><th>Status</th><th>Attempts / provider result</th><th>Actions</th></tr></thead><tbody>{query.data?.jobs.map(job=><tr key={job.id}>{admin && <td>{job.user_id}</td>}<td><b>{job.kind.replaceAll('_',' ')} · {job.platform}</b><p className="max-w-48 break-words text-xs text-muted-foreground">{job.source_id}</p></td><td>{new Date(job.run_at).toLocaleString('en-GB',{timeZone:job.timezone})}<p className="text-xs text-muted-foreground">{job.timezone}</p></td><td><span className="font-medium">{job.status}</span>{job.last_error && <p className="mt-1 max-w-64 text-xs text-destructive">{job.last_error}</p>}</td><td>{job.attempts}<p className="max-w-44 break-all text-xs">{job.provider_id || '—'}</p></td><td><div className="flex flex-wrap gap-1">
   {['scheduled','paused','blocked','failed'].includes(job.status) && <><Button variant="ghost" size="icon" title="Edit execution time" aria-label="Edit execution time" disabled={mutate.isPending} onClick={()=>{setEditing(job);setEditTime('');}}><Pencil/></Button><Button variant="ghost" size="icon" title="Cancel job" aria-label="Cancel job" disabled={mutate.isPending} onClick={()=>action(job,'cancel')}><X/></Button></>}
   {job.status==='scheduled' && <Button variant="ghost" size="icon" title="Pause job" aria-label="Pause job" onClick={()=>action(job,'pause')}><Pause/></Button>}
   {job.status==='paused' && <Button variant="ghost" size="icon" title="Resume job" aria-label="Resume job" onClick={()=>action(job,'resume')}><Play/></Button>}
   {['blocked','failed'].includes(job.status) && <Button variant="ghost" size="icon" title="Retry after correcting eligibility" aria-label="Retry job" onClick={()=>action(job,'retry')}><RefreshCw/></Button>}
   <Button variant="ghost" size="icon" title="Job history" aria-label="Job history" onClick={()=>void schedulerRequest<{history:NonNullable<typeof history>}>(`${endpoint}/${job.id}/history`).then(r=>setHistory(r.history)).catch(e=>toast.error(e.message))}><History/></Button>
   {job.kind==='post' && <Button variant="outline" size="sm" onClick={()=>void schedulerRequest<{verified:boolean}>(`${endpoint}/${job.id}/reconcile`,'POST',{}).then(r=>toast[r.verified?'success':'warning'](r.verified?'Post verified on provider':'Post not found in the latest provider results')).catch(e=>toast.error(e.message))}>Check provider</Button>}
  </div></td></tr>)}</tbody></table></div>
  {!query.isLoading && query.data?.jobs.length===0 && <p className="py-6 text-sm text-muted-foreground">No scheduled jobs.</p>}
  {history && <div className="space-y-3 border-t border-border pt-4"><div className="flex justify-between"><h3 className="font-semibold">Execution history</h3><Button variant="ghost" size="icon" aria-label="Close history" onClick={()=>setHistory(null)}><X/></Button></div>{history.map((entry,i)=><p key={i} className="text-sm">{new Date(entry.created_at).toLocaleString()} · {entry.status}{entry.detail?` · ${entry.detail}`:''}</p>)}</div>}
 </section>;
}
