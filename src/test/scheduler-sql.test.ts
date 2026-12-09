import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { beforeAll, afterAll, beforeEach, describe, it, expect } from 'vitest';
let db:PGlite;
const user='00000000-0000-4000-8000-0000000000aa';
const id='00000000-0000-4000-8000-0000000000bb';
beforeAll(async()=>{
 db=new PGlite();
 await db.exec(`CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role; CREATE SCHEMA auth;
 CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';
 CREATE TYPE app_role AS ENUM ('admin','user');
 CREATE FUNCTION has_role(uuid,app_role) RETURNS boolean LANGUAGE sql AS 'SELECT false';
 CREATE TABLE profiles(id uuid PRIMARY KEY); INSERT INTO profiles VALUES('${user}');
 CREATE FUNCTION update_updated_at_column() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at=now(); RETURN NEW; END $$;`);
 await db.exec(readFileSync('supabase/migrations/20261209200120_1867e047-5179-4781-b0fd-a22bc8d3287f.sql','utf8'));
});
afterAll(async()=>{await db.close();});
beforeEach(async()=>{
 await db.exec(`DELETE FROM scheduler_jobs; INSERT INTO scheduler_jobs(id,user_id,kind,source_id,platform,run_at) VALUES('${id}','${user}','post','post-1','facebook',now()-interval '1 minute');`);
});
const claim=(revision=1)=>db.query<{lease_token:string}>(`SELECT * FROM selliboo_claim_scheduler_job($1,$2)`,[id,revision]);
const edit=(action:string,revision=1)=>db.query(`SELECT * FROM selliboo_edit_scheduler_job($1,$2,$3,$4,NULL)`,[id,user,revision,action]);
describe('persistent scheduler SQL',()=>{
 it('claims once under duplicate concurrent worker invocations',async()=>{const results=await Promise.all([claim(),claim()]);expect(results.reduce((n,r)=>n+r.rows.length,0)).toBe(1);});
 it('editing invalidates the previous invocation revision',async()=>{await edit('edit');expect((await claim()).rows).toHaveLength(0);expect((await claim(2)).rows).toHaveLength(1);});
 it('cancelled jobs do not execute',async()=>{await edit('cancel');expect((await claim(2)).rows).toHaveLength(0);});
 it('paused jobs stay idle until resumed',async()=>{await edit('pause');expect((await claim(2)).rows).toHaveLength(0);await edit('resume',2);expect((await claim(3)).rows).toHaveLength(1);});
 it('future UTC jobs cannot be claimed early',async()=>{await db.query('UPDATE scheduler_jobs SET run_at=now()+interval \'1 hour\' WHERE id=$1',[id]);expect((await claim()).rows).toHaveLength(0);});
 it('a different merchant cannot edit the job',async()=>{const response=await db.query('SELECT * FROM selliboo_edit_scheduler_job($1,$2,1,\'cancel\',NULL)',[id,'00000000-0000-4000-8000-0000000000cc']);expect(response.rows).toHaveLength(0);});
 it('execution prevents cancellation once the atomic claim wins',async()=>{await claim();expect((await edit('cancel')).rows).toHaveLength(0);});
 it('only the matching execution lease can save a result',async()=>{await claim();const result=await db.query(`SELECT * FROM selliboo_finish_scheduler_job($1,$2,'succeeded','remote-1','{}',NULL)`,[id,'00000000-0000-4000-8000-0000000000cc']);expect(result.rows).toHaveLength(0);});
 it('confirmed publishing cannot be retried or claimed twice',async()=>{const result=await claim();const lease=result.rows[0]?.lease_token;if(!lease)throw new Error('Missing lease');await db.query(`SELECT * FROM selliboo_finish_scheduler_job($1,$2,'succeeded','remote-1','{}',NULL)`,[id,lease]);expect((await edit('retry')).rows).toHaveLength(0);expect((await claim()).rows).toHaveLength(0);});
 it('lost provider responses stay unknown and cannot be retried',async()=>{const result=await claim();const lease=result.rows[0]?.lease_token;if(!lease)throw new Error('Missing lease');await db.query(`SELECT * FROM selliboo_finish_scheduler_job($1,$2,'unknown',NULL,'{}','response lost')`,[id,lease]);expect((await edit('retry')).rows).toHaveLength(0);expect((await claim()).rows).toHaveLength(0);});
 it('blocked preflight jobs can retry after eligibility is corrected',async()=>{const result=await claim();const lease=result.rows[0]?.lease_token;if(!lease)throw new Error('Missing lease');await db.query(`SELECT * FROM selliboo_finish_scheduler_job($1,$2,'blocked',NULL,'{}','consent missing')`,[id,lease]);await edit('retry');expect((await claim(2)).rows).toHaveLength(1);});
 it('history persists scheduling, claim, and provider success',async()=>{const result=await claim();const lease=result.rows[0]?.lease_token;if(!lease)throw new Error('Missing lease');await db.query(`SELECT * FROM selliboo_finish_scheduler_job($1,$2,'succeeded','remote-1','{}',NULL)`,[id,lease]);const history=await db.query<{status:string}>('SELECT status FROM scheduler_job_history WHERE job_id=$1 ORDER BY created_at',[id]);expect(history.rows.map(r=>r.status)).toEqual(['scheduled','processing','succeeded']);});
});
