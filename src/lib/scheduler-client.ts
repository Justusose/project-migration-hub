import { getActiveAccessToken } from './auth-session';
import { withImpersonationFetch } from './admin';
export async function schedulerRequest<T>(path:string,method='GET',body?:unknown):Promise<T> {
 const token=await getActiveAccessToken();
 if(!token) throw new Error('Please sign in again');
 const response=await withImpersonationFetch(path,{method,headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
 const result=await response.json();
 if(!response.ok) throw new Error(result.error || 'Scheduling request failed');
 return result as T;
}
