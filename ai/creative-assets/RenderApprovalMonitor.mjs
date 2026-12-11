// Cooperative cancellation; a failed authority check fails closed.
export async function renderWithApproval({renderer,approvals,input,intervalMs=250,heartbeat}){
 const controller=new AbortController();let stopped=false,timer,pending=Promise.resolve();
 const poll=()=>{pending=(async()=>{try{await approvals.assertApproved(input);if(heartbeat)await heartbeat();}catch(e){controller.abort(e);}finally{if(!stopped&&!controller.signal.aborted)timer=setTimeout(poll,intervalMs);}})();};
 try{await approvals.assertApproved(input);if(heartbeat){await heartbeat();await approvals.assertApproved(input);}timer=setTimeout(poll,intervalMs);const result=await renderer.render(input,{signal:controller.signal});stopped=true;clearTimeout(timer);await pending;controller.signal.throwIfAborted();await approvals.assertApproved(input);return result;}
 finally{stopped=true;clearTimeout(timer);}
}
