import { createFileRoute } from '@tanstack/react-router';
export const Route = createFileRoute('/api/public/scheduler')({
  server:{handlers:{
    GET:async({request})=>(await import('@/server/scheduler-inngest.server')).schedulerServe(request),
    POST:async({request})=>(await import('@/server/scheduler-inngest.server')).schedulerServe(request),
    PUT:async({request})=>(await import('@/server/scheduler-inngest.server')).schedulerServe(request),
  }},
});
